// Google Calendar both ways (backlog 3.00f): free/busy, three free times, the invite itself (insert / move / cancel),
// and the read rules for what the calendar brings into Muntej (calendarItems, pure: providers/google.ts uses it).
// Writing needs https://www.googleapis.com/auth/calendar.events, asked only on the first send (incremental sign-in).
//
// QA: a connection whose cursor has qa_fake = true in the QA company never calls Google: busy times come from
// cursor.qa_busy, hidden calendars from cursor.qa_hidden, the granted scope from cursor.qa_scope, and every write is
// recorded in cursor.qa_calls (scripts/qa/calendar-cases.mjs judges them).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { Fetched, Tokens } from './connections.ts';

export const CAL = 'https://www.googleapis.com/calendar/v3';
export const WRITE_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
export const QA_ACCOUNT = 'a0000000-0000-4000-b000-000000000001';
/** Sun–Thu, 09:00–17:00 Riyadh (UTC+3 all year) */
const WORK_DAYS = [0, 1, 2, 3, 4];
const DAY_START = 9;
const DAY_END = 17;
const RIYADH_MS = 3 * 3_600_000;

/** the granted scopes allow writing events (calendar.events, or the whole calendar) */
export const canWrite = (scope: string | null | undefined) =>
  (scope ?? '').split(/\s+/).some((s) => s === WRITE_SCOPE || s === 'https://www.googleapis.com/auth/calendar');

/** what kind of failure a calendar read hit (the app shows one plain sentence per kind; the raw text is for logs, R7) */
export type CalErrorKind = 'sign_in' | 'api_off' | 'tool_down' | 'other';
export function calErrorKind(msg: string): CalErrorKind {
  if (/has not been used|is disabled|accessNotConfigured|SERVICE_DISABLED|API not enabled/i.test(msg)) return 'api_off';
  if (/sign in again|invalid_grant|revoked|expired|unauthori[sz]ed|\b401\b|\b403\b|insufficient/i.test(msg)) return 'sign_in';
  if (/\b5\d\d\b|\b429\b|timed? ?out|fetch failed|ECONN|unavailable|socket/i.test(msg)) return 'tool_down';
  return 'other';
}

/** a Google event id from the meeting's id (base32hex: 0-9 a-v): a retried insert gets 409, never a second invite */
export const eventIdOf = (meetingId: string) => `mtj${meetingId.replace(/-/g, '').toLowerCase()}`;

export type Busy = { start: string; end: string };
/** name = the first name (for sentences); full = the full name on the card; check = a domain this email is one typo
 *  away from («تأكد من إيميل علي: exampel.com»), set by meetings.ts emailChecks */
export type Attendee = { profile_id?: string | null; name: string; full?: string; email: string; kind: 'team' | 'outside'; seen?: 'free' | 'busy' | 'unknown'; check?: string | null };
export type Inserted = { id: string; htmlLink: string | null; meetLink: string | null };

export interface Cal {
  /** busy times of each address ('primary' = the person), and the addresses whose calendar Google won't show */
  freeBusy(emails: string[], from: Date, to: Date): Promise<{ busy: Record<string, Busy[]>; hidden: Set<string> }>;
  insert(o: { id: string; requestId: string; title: string; start: string; end: string; attendees: string[]; description?: string | null }): Promise<Inserted>;
  patch(id: string, o: { start?: string; end?: string; attendees?: string[]; description?: string | null }): Promise<void>;
  remove(id: string): Promise<void>;
}

/** fewer than 409/404 retries: Google's "already exists" / "already gone" are answers, not failures */
export class GcalError extends Error {
  constructor(public status: number, msg: string) {
    super(msg);
  }
}

async function call<T>(t: Tokens, method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${t.access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (res.status === 401) throw new GcalError(401, 'Sign in again');
  if (res.status === 204) return {} as T;
  if (!res.ok) throw new GcalError(res.status, `Google ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

/** the real calendar, signed in as the person */
export function googleCal(t: Tokens): Cal {
  return {
    async freeBusy(emails, from, to) {
      const ids = ['primary', ...emails.filter((e) => e && e !== 'primary')];
      const r = await call<{ calendars?: Record<string, { busy?: Busy[]; errors?: unknown[] }> }>(t, 'POST', `${CAL}/freeBusy`, {
        timeMin: from.toISOString(),
        timeMax: to.toISOString(),
        timeZone: 'Asia/Riyadh',
        items: ids.map((id) => ({ id })),
      });
      const busy: Record<string, Busy[]> = {};
      const hidden = new Set<string>();
      for (const id of ids) {
        const c = r.calendars?.[id];
        // a calendar the person can't see (another company, not shared): Google answers with errors, no busy list
        if (!c || (c.errors?.length ?? 0) > 0) hidden.add(id);
        else busy[id] = c.busy ?? [];
      }
      return { busy, hidden };
    },
    async insert(o) {
      const ev = await call<{ id: string; htmlLink?: string; hangoutLink?: string; conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] } }>(
        t,
        'POST',
        `${CAL}/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all`,
        {
          id: o.id,
          summary: o.title,
          ...(o.description ? { description: o.description } : {}),
          start: { dateTime: o.start, timeZone: 'Asia/Riyadh' },
          end: { dateTime: o.end, timeZone: 'Asia/Riyadh' },
          attendees: o.attendees.map((email) => ({ email })),
          conferenceData: { createRequest: { requestId: o.requestId, conferenceSolutionKey: { type: 'hangoutsMeet' } } },
        },
      );
      return { id: ev.id, htmlLink: ev.htmlLink ?? null, meetLink: ev.hangoutLink ?? ev.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video')?.uri ?? null };
    },
    async patch(id, o) {
      await call(t, 'PATCH', `${CAL}/calendars/primary/events/${encodeURIComponent(id)}?sendUpdates=all`, {
        ...(o.start ? { start: { dateTime: o.start, timeZone: 'Asia/Riyadh' } } : {}),
        ...(o.end ? { end: { dateTime: o.end, timeZone: 'Asia/Riyadh' } } : {}),
        ...(o.attendees ? { attendees: o.attendees.map((email) => ({ email })) } : {}),
        ...(o.description !== undefined ? { description: o.description ?? '' } : {}),
      });
    },
    async remove(id) {
      await call(t, 'DELETE', `${CAL}/calendars/primary/events/${encodeURIComponent(id)}?sendUpdates=all`);
    },
  };
}

/** the event the person already has under this id (after a 409 on insert: the first send did reach Google) */
export async function getEvent(t: Tokens, id: string): Promise<Inserted | null> {
  try {
    const ev = await call<{ id: string; htmlLink?: string; hangoutLink?: string; status?: string }>(t, 'GET', `${CAL}/calendars/primary/events/${encodeURIComponent(id)}`);
    return ev.status === 'cancelled' ? null : { id: ev.id, htmlLink: ev.htmlLink ?? null, meetLink: ev.hangoutLink ?? null };
  } catch {
    return null;
  }
}

/** QA only: the QA company's connection marked qa_fake (never a real company's, whatever its cursor says) */
export const isQaFake = (cursor: unknown, accountId: string | null | undefined) =>
  accountId === QA_ACCOUNT && ((cursor ?? {}) as Record<string, unknown>).qa_fake === true;

/** QA's stand-in for Google: reads its busy times from the cursor and records every write there */
export function fakeCal(admin: SupabaseClient, connId: string, cursor: Record<string, unknown>): Cal {
  const record = async (entry: Record<string, unknown>) => {
    // read again right before writing: another call of the same run may have recorded one meanwhile
    const { data } = await admin.from('connections').select('cursor').eq('id', connId).maybeSingle();
    const cur = (data?.cursor ?? {}) as Record<string, unknown>;
    const calls = Array.isArray(cur.qa_calls) ? (cur.qa_calls as unknown[]) : [];
    await admin.from('connections').update({ cursor: { ...cur, qa_calls: [...calls, { ...entry, at: new Date().toISOString() }].slice(-50) } }).eq('id', connId);
    return calls as Record<string, unknown>[];
  };
  return {
    async freeBusy(emails) {
      const all = (cursor.qa_busy ?? {}) as Record<string, Busy[]>;
      const hiddenList = Array.isArray(cursor.qa_hidden) ? (cursor.qa_hidden as string[]) : [];
      const busy: Record<string, Busy[]> = {};
      const hidden = new Set<string>();
      for (const id of ['primary', ...emails]) {
        if (hiddenList.includes(id)) hidden.add(id);
        else busy[id] = all[id] ?? [];
      }
      return { busy, hidden };
    },
    async insert(o) {
      const before = await record({ op: 'insert', id: o.id, title: o.title, start: o.start, attendees: o.attendees, description: o.description ?? null });
      if (before.some((c) => c.op === 'insert' && c.id === o.id)) throw new GcalError(409, 'Google 409: already exists');
      return { id: o.id, htmlLink: `https://calendar.google.com/calendar/event?eid=${o.id}`, meetLink: 'https://meet.google.com/qaa-test-mtj' };
    },
    async patch(id, o) {
      await record({ op: 'patch', id, ...o });
    },
    async remove(id) {
      await record({ op: 'delete', id });
    },
  };
}

// ─── times ──────────────────────────────────────────────────────────────────────

/** Riyadh wall-clock parts of an instant */
export function riyadh(at: Date | number | string) {
  const d = new Date(new Date(at).getTime() + RIYADH_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), dow: d.getUTCDay(), h: d.getUTCHours(), min: d.getUTCMinutes() };
}
const pad = (n: number) => String(n).padStart(2, '0');
/** an ISO instant from a Riyadh date (YYYY-MM-DD) and time */
export const riyadhIso = (date: string, h: number, min = 0) => new Date(`${date}T${pad(h)}:${pad(min)}:00+03:00`).toISOString();
export const riyadhDate = (at: Date | number | string) => {
  const p = riyadh(at);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
};

/** a meeting and a busy time overlap, keeping bufferMin free before and after the busy time */
const overlaps = (a0: number, a1: number, b: Busy, bufferMin = 0) => a0 < Date.parse(b.end) + bufferMin * 60_000 && Date.parse(b.start) - bufferMin * 60_000 < a1;

/** the busy times that overlap this time (with a buffer around each, for meetings Muntej proposes) */
export function clashesAt(own: Busy[], start: string, end: string, bufferMin = 0): Busy[] {
  const a0 = Date.parse(start);
  const a1 = Date.parse(end);
  return own.filter((b) => overlaps(a0, a1, b, bufferMin));
}

/** the free start nearest the asked one (owner, 5 Dec 2026, option A): the same day first (before or after, the later on
 *  a tie), then the next working days; work days 09–17 Riyadh on the half hour, bufferMin around busy times */
export function nearestFree(busy: Busy[], durationMin: number, asked: string, now = Date.now(), bufferMin = 0): string | null {
  const day = riyadhDate(asked);
  const a = Date.parse(asked);
  const same = freeSlots(busy, durationMin, `${day}T00:00:00+03:00`, now, undefined, 16, bufferMin).filter((s) => riyadhDate(s) === day);
  if (same.length) return same.sort((x, y) => Math.abs(Date.parse(x) - a) - Math.abs(Date.parse(y) - a) || Date.parse(y) - Date.parse(x))[0];
  return freeSlots(busy, durationMin, new Date(Date.parse(`${day}T00:00:00+03:00`) + 86_400_000).toISOString(), now, undefined, 1, bufferMin)[0] ?? null;
}

/** three free times (work days 09–17 Riyadh, on the half hour) from the asked day on, when nobody whose calendar is
 *  seen is busy; never the asked time itself, never in the next 15 minutes */
export function freeSlots(busy: Busy[], durationMin: number, from: string, now = Date.now(), skip?: string, count = 3, bufferMin = 0): string[] {
  const out: string[] = [];
  const dur = durationMin * 60_000;
  let day = riyadhDate(Math.max(Date.parse(from), now));
  for (let i = 0; i < 14 && out.length < count; i++) {
    const dow = new Date(`${day}T12:00:00+03:00`).getUTCDay();
    if (WORK_DAYS.includes(dow))
      for (let h = DAY_START * 2; h < DAY_END * 2 && out.length < count; h++) {
        const s = Date.parse(riyadhIso(day, Math.floor(h / 2), (h % 2) * 30));
        if (s + dur > Date.parse(riyadhIso(day, DAY_END))) break;
        if (s < now + 15 * 60_000 || s < Date.parse(from) - 12 * 3_600_000) continue;
        if (skip && Math.abs(s - Date.parse(skip)) < 60_000) continue;
        if (busy.some((b) => overlaps(s, s + dur, b, bufferMin))) continue;
        out.push(new Date(s).toISOString());
      }
    day = riyadhDate(Date.parse(`${day}T12:00:00+03:00`) + 86_400_000);
  }
  return out;
}

// ─── reading the calendar into Muntej ───────────────────────────────────────────

export type CalEvent = {
  id: string;
  recurringEventId?: string;
  summary?: string;
  description?: string;
  status?: string;
  visibility?: string;
  organizer?: { displayName?: string; email?: string; self?: boolean };
  attendees?: { email?: string; displayName?: string; self?: boolean; responseStatus?: string; resource?: boolean }[];
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
};

/** a short stable hash (FNV-1a): the same notes on a weekly repeat are read once */
export function hashText(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** HTML (invites) → plain text */
export const plainText = (html: string) =>
  html
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();

/**
 * What the calendar brings into Muntej (each one waits for the person's OK in the found-task list):
 *   invite waiting for your answer → one ready task «Answer the «X» invite», due when it starts (no AI)
 *   a meeting in the next 48 h with an agenda → read for prep asked of someone before it
 *   a meeting that ended since the last read, with notes → read for to-dos
 * Never: private events, events you declined, a plain meeting with no agenda / notes, the same notes of a weekly repeat
 * twice (externalId = series id + notes hash). A plain meeting, invite, time or topic list is never a task (the reader's
 * prompt says so and intake-core drops «حضور اجتماع» / attend titles from these sources).
 */
export function calendarItems(events: CalEvent[], cursor: Record<string, unknown>, me: { ar: boolean; now?: number }): Fetched[] {
  const now = me.now ?? Date.now();
  const since = typeof cursor.since === 'string' ? Date.parse(cursor.since) : now - 7 * 86_400_000;
  const out: Fetched[] = [];
  const seen = new Set<string>();
  for (const ev of events) {
    if (ev.status === 'cancelled' || ev.visibility === 'private' || ev.visibility === 'confidential') continue;
    const self = (ev.attendees ?? []).find((a) => a.self);
    if (self?.responseStatus === 'declined') continue;
    const start = Date.parse(ev.start?.dateTime ?? ev.start?.date ?? '');
    const end = Date.parse(ev.end?.dateTime ?? ev.end?.date ?? '');
    if (Number.isNaN(start) || Number.isNaN(end)) continue;
    const series = ev.recurringEventId ?? ev.id;
    const organiser = ev.organizer?.displayName ?? ev.organizer?.email ?? '';
    const invited = (ev.attendees ?? [])
      .filter((a) => !a.self && !a.resource)
      .map((a) => a.displayName ?? a.email ?? '')
      .filter(Boolean)
      .slice(0, 30);
    const head = [`Meeting: ${ev.summary ?? ''}`, ...(organiser ? [`Organiser: ${organiser}`] : []), ...(invited.length ? [`Invited: ${invited.join(', ')}`] : [])];
    const notes = plainText(ev.description ?? '');
    const title = (ev.summary ?? '').trim() || (me.ar ? 'اجتماع' : 'a meeting');

    // 1. an invite still waiting for the person's answer (someone else's meeting, not started yet)
    if (self?.responseStatus === 'needsAction' && !ev.organizer?.self && start > now) {
      const key = `calinv:${series}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({
          externalId: key,
          source: 'calendar',
          text: [...head, `Starts: ${new Date(start).toISOString()}`, '', 'Invite waiting for your answer.'].join('\n'),
          sender: organiser || null,
          subject: ev.summary ?? null,
          receivedAt: new Date(Math.min(now, start)).toISOString(),
          task: {
            title: me.ar ? `رد على دعوة «${title}»` : `Answer the «${title}» invite`,
            due_at: new Date(start).toISOString(),
            priority: start - now < 24 * 3_600_000 ? 'high' : 'medium',
            description: organiser ? (me.ar ? `من ${organiser}` : `From ${organiser}`) : null,
            link: null,
          },
        });
      }
      continue;
    }
    if (notes.length < 80) {
      // a plain meeting is never a task; but one that took place still tells the task to hold it that it was held
      // (findMeetingHeld, «يبان إنها خلصت»): read once per instance, never for tasks
      if (end >= since && end <= now) {
        const key = `calheld:${ev.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ externalId: key, source: 'calendar', text: head.join('\n'), sender: organiser || null, subject: ev.summary ?? null, receivedAt: new Date(end).toISOString(), heldOnly: true });
        }
      }
      continue;
    }

    // 2. coming up in the next 48 h with an agenda: prep someone was asked for before it
    if (start > now && start - now <= 48 * 3_600_000) {
      const key = `calprep:${series}:${hashText(notes)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        externalId: key,
        source: 'calendar',
        text: [
          ...head,
          `Starts: ${new Date(start).toISOString()}`,
          '',
          'Upcoming meeting. Only preparation that the agenda asks of someone BEFORE the meeting is a task (due before it starts). The meeting itself, attending it, and the agenda topics are never tasks.',
          '',
          notes,
        ]
          .join('\n')
          .slice(0, 8000),
        sender: organiser || null,
        subject: ev.summary ?? null,
        receivedAt: new Date(now).toISOString(),
      });
      continue;
    }

    // 3. ended since the last read, with notes: the to-dos in them
    if (end >= since && end <= now) {
      const key = `cal:${series}:${hashText(notes)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        externalId: key,
        source: 'calendar',
        text: [...head, '', 'Notes:', notes].join('\n').slice(0, 8000),
        sender: organiser || null,
        subject: ev.summary ?? null,
        receivedAt: new Date(end).toISOString(),
      });
    }
  }
  return out;
}
