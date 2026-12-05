// Meetings in the person's Google Calendar (backlog 3.00f): the card's data (payload.meeting + the live row, table
// meetings, own rows only) and its taps (muntej-chat apply_meeting: the server re-reads the row and answers with what
// really happened).
import { useQuery } from '@tanstack/react-query';
import * as ExpoLinking from 'expo-linking';
import { localizeRows } from '@/lib/api/localize';
import type { Language } from '@/lib/i18n';
import { supabase } from '@/lib/supabase';
import { toError } from '@/features/capture/api';
import type { ChatMessage } from './api';

/** name = first name; full = the full name on the card; check = the domain this email is one typo away from */
export type MeetingAttendee = { profile_id?: string | null; name: string; full?: string; email: string; kind: 'team' | 'outside'; seen?: 'free' | 'busy' | 'unknown'; check?: string | null };
/** «عدّل»: emails / names to remove, names or emails to add, the description (absent = unchanged) */
export type MeetingEdit = { remove: string[]; add: string[]; description?: string | null };
export type MeetingStatus = 'proposed' | 'awaiting_permission' | 'sending' | 'sent' | 'dismissed' | 'cancelled' | 'failed';
export type MeetingSnap = {
  id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  attendees: MeetingAttendee[];
  description?: string | null;
  duration_min?: number;
  from: string | null;
  meet: boolean;
  clash: { start: string; end: string }[];
  free_slots: string[];
  status: MeetingStatus;
  html_link: string | null;
  /** why it is at this time (owner, 5 Dec 2026: no overlapping times) */
  plan?: MeetingPlan | null;
};
/** asked_at null = he said no time (the first time free for all); moved = the asked time clashed */
/** a meeting in the way: its own start, and whether it only comes within the 10-minute buffer */
export type MeetingHit = { at: string; near: boolean };
export type MeetingPlan = {
  asked_at: string | null;
  moved: boolean;
  own_at: string | null;
  own?: MeetingHit | null;
  busy_names: string[];
  busy?: (MeetingHit & { name: string })[];
  free_names: string[];
  unseen: string[];
  clash_names: string[];
  own_clash: boolean;
  own_now?: MeetingHit | null;
  busy_now?: (MeetingHit & { name: string })[];
};
/** «10:00 عندك اجتماع ثاني. أرسلها كذا؟» */
export type MeetingConfirm = { meeting_id: string; at: string; own_clash: boolean; busy_names: string[] };
export type MeetingChange = {
  meeting_id: string;
  op: 'reschedule' | 'cancel';
  title: string;
  old_starts_at: string;
  starts_at: string | null;
  ends_at: string | null;
  names: string[];
};
export type MeetingParts = {
  meeting: MeetingSnap | null;
  change: MeetingChange | null;
  times: { meeting_id: string; slots: string[] } | null;
  grantUrl: string | null;
  taskClosed: { log_id: string; title: string; status: string } | null;
  connectCalendar: boolean;
  confirm: MeetingConfirm | null;
};

/** the meeting parts of a chat message's payload, or null when it has none */
export function meetingParts(payload: unknown): MeetingParts | null {
  const p = (payload ?? {}) as Record<string, unknown>;
  const parts: MeetingParts = {
    meeting: (p.meeting as MeetingSnap | undefined) ?? null,
    change: (p.meeting_change as MeetingChange | undefined) ?? null,
    times: (p.meeting_times as MeetingParts['times'] | undefined) ?? null,
    grantUrl: ((p.meeting_grant as { url?: string } | undefined)?.url as string | undefined) ?? null,
    taskClosed: (p.task_closed as MeetingParts['taskClosed'] | undefined) ?? null,
    connectCalendar: p.connect_calendar === true,
    confirm: (p.meeting_confirm as MeetingConfirm | undefined) ?? null,
  };
  return parts.meeting || parts.change || parts.times || parts.connectCalendar || parts.confirm ? parts : null;
}

// meetings isn't in the generated types yet
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = supabase as any;

/** the row as it is now (status, the calendar link): a card from earlier shows what really happened since */
export function useMeetingRow(id: string | null | undefined) {
  return useQuery({
    queryKey: ['meeting', id],
    enabled: !!id,
    queryFn: async (): Promise<Pick<MeetingSnap, 'status' | 'starts_at' | 'ends_at' | 'html_link' | 'free_slots' | 'attendees' | 'clash' | 'description'> | null> => {
      const { data, error } = await untyped
        .from('meetings')
        .select('status, starts_at, ends_at, html_link, free_slots, attendees, clash, description')
        .eq('id', id)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ?? null;
    },
    staleTime: 15_000,
  });
}

export type MeetingOp = 'send' | 'times' | 'retime' | 'not_now' | 'reschedule' | 'cancel' | 'edit' | 'free';

/** one tap on the card; the stored result message comes back (its chat gets it) */
export async function applyMeetingOp(
  meetingId: string,
  op: MeetingOp,
  lang: Language,
  cardId: string,
  extra: { starts_at?: string | null; confirmed?: boolean; keep?: boolean; edit?: MeetingEdit } = {},
): Promise<ChatMessage[]> {
  // after «اسمح بالإرسال» Google sends the person back into the chat
  const redirect = ExpoLinking.createURL('/02-capture');
  const { data, error } = await supabase.functions.invoke<{ messages: ChatMessage[] }>('muntej-chat', {
    body: { apply_meeting: { meeting_id: meetingId, op, redirect, ...extra }, lang, card_id: cardId },
  });
  if (error) throw await toError(error);
  return localizeRows(data?.messages ?? [], ['content']);
}
