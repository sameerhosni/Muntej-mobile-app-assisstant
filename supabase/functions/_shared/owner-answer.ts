// Answers to "who owns it?", read by the server itself (owner, 3 Dec 2026: «المسؤول: خليها عندى» left the task with
// nobody and the model claimed it was done; «فيصل واروى» renamed the task instead of giving it). R185.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { buildPlan } from './followup-plan.ts';

type Person = { id: string; full_name: string; full_name_ar: string | null };

/** Arabic spelling folded: hamza forms, alef maqsura, taa marbuta, diacritics and tatweel */
export const fold = (s: string) =>
  s
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/‏|‎/g, '')
    .trim();

/** the chip's «المسؤول: » / "Owner: " in front, and end punctuation, taken off */
export const stripOwnerPrefix = (s: string) =>
  s
    .trim()
    .replace(/^(?:المسؤول|المسئول|المسؤوله|owner|मालिक|ज़िम्मेदार)\s*[:：\-–]\s*/i, '')
    .replace(/[.!؟?،,\s]+$/u, '')
    .trim();

/** «خليها عندي», «عندى», «خلها علي», «أنا أسويها», «لي», "I'll do it", "keep it with me", «मैं करूँगा» */
export function isSelfAnswer(text: string): boolean {
  const s = fold(stripOwnerPrefix(text)).replace(/\s+/g, ' ');
  if (!s || s.length > 40) return false;
  return (
    /^(?:(?:خليها|خلها|خلّيها|خليه|خله|خلي|اتركها|حطها|حطيها|سجلها|اعطها|عطها|اعطيها)\s+)?(?:عندي|علي|لي|معي|باسمي|لنفسي)(?:\s+(?:انا|انت))?$/.test(s) ||
    /^(?:انا|انا المسؤول|انا اللي بسويها|انا بسويها|انا اسويها|انا بخلصها|انا اخلصها|بسويها انا|اسويها انا|بسويها|اسويها بنفسي|بنفسي|انا بنفسي)$/.test(s) ||
    /^(?:me|mine|myself|i will|i'll do it|i will do it|i'll take it|i'll handle it|keep it|keep it with me|leave it with me|assign (?:it )?to me|give it to me)$/i.test(s) ||
    /^(?:मैं|मैं करूँगा|मैं करूंगा|मैं करूँगी|मैं करूंगी|मुझे दो|मेरे पास रखो)$/.test(s)
  );
}

const SEP = /^(?:و|and|&|،|,)$/i;

/**
 * The message is only names of people on the team («فيصل», «فيصل واروى», «Faisal and Noura», «فيصل الخضيري»): their
 * ids in order. Anything else in it, a name that fits nobody, or a first name two people share with nothing after it
 * to tell them apart → null (the model and its "which person?" question handle it).
 */
export function namesOnly(text: string, team: Person[], prefer: string[] = []): string[] | null {
  const raw = stripOwnerPrefix(text);
  if (!raw || raw.length > 80) return null;
  const words = fold(raw)
    .replace(/[،,&]/g, ' $& ')
    .split(/\s+/)
    .filter(Boolean);
  const names = (p: Person) => [p.full_name_ar, p.full_name].filter((n): n is string => !!n).map((n) => fold(n).split(/\s+/).filter(Boolean));
  const ids: string[] = [];
  let i = 0;
  while (i < words.length) {
    if (SEP.test(words[i])) {
      i++;
      continue;
    }
    // «واروى»: "and" glued to the name
    const tries = [words[i], ...(words[i].length > 3 && words[i].startsWith('و') ? [words[i].slice(1)] : [])];
    let hit: { id: string; used: number } | null = null;
    for (const w of tries) {
      const byFirst = team.filter((p) => names(p).some((n) => n[0] === w));
      if (!byFirst.length) continue;
      // a second word that is this person's family name decides between people with the same first name
      const next = words[i + 1];
      const withNext = next ? byFirst.filter((p) => names(p).some((n) => n[0] === w && n.slice(1).includes(next))) : [];
      // or the one the task itself names («فيصل» for «اجتماع مع فيصل الخضيري»)
      const named = byFirst.filter((p) => prefer.includes(p.id));
      if (withNext.length === 1) hit = { id: withNext[0].id, used: 2 };
      else if (byFirst.length === 1) hit = { id: byFirst[0].id, used: 1 };
      else if (named.length === 1) hit = { id: named[0].id, used: 1 };
      else return null;
      break;
    }
    if (!hit) return null;
    if (!ids.includes(hit.id)) ids.push(hit.id);
    i += hit.used;
  }
  return ids.length ? ids : null;
}

/** «اضفها فقط», «سجلها كذا», «خلاص اضفها», "just add it", "save it as is" */
export function isJustAdd(text: string): boolean {
  const s = fold(text).replace(/[.!؟?،,]+$/u, '').replace(/\s+/g, ' ').trim();
  return (
    /^(?:خلاص\s+)?(?:اضفها|ضيفها|ضفها|سجلها|احفظها|خلها|خليها)(?:\s+(?:فقط|بس|كذا|زي ما هي|مثل ما هي|بدون مسؤول))?(?:\s+(?:فقط|بس))?$/.test(s) &&
      !/^(?:خلها|خليها)$/.test(s)
  ) || /^(?:just )?(?:add|save) it(?: as is| anyway| like that)?$|^just add it$|^save as is$/i.test(s);
}

/** people named in a task's title, for one-tap "who owns it?" choices (at most 3) */
export function namedIn(title: string, team: Person[], skip: string[] = []): string[] {
  const words = new Set(
    fold(title)
      .split(/[\s،,]+/)
      .flatMap((w) => [w, ...(w.length > 3 && w.startsWith('و') ? [w.slice(1)] : []), ...(w.length > 3 && w.startsWith('ل') ? [w.slice(1)] : [])]),
  );
  const parts = (p: Person) => [p.full_name_ar, p.full_name].filter((n): n is string => !!n).map((n) => fold(n).split(/\s+/).filter(Boolean));
  const hits = team.filter((p) => parts(p).some((n) => n[0].length > 1 && words.has(n[0])));
  const out: string[] = [];
  for (const p of hits) {
    if (skip.includes(p.id)) continue;
    // two people with this first name: only the one whose other name is in the title too
    const twins = hits.filter((q) => q.id !== p.id && parts(q).some((n) => parts(p).some((m) => m[0] === n[0])));
    if (twins.length && !parts(p).some((n) => n.slice(1).some((w) => words.has(w)))) continue;
    out.push(p.id);
    if (out.length === 3) break;
  }
  return out;
}

/** a task that just got its owner outside the chat (WhatsApp «🙋 عندي»): the follow-up plan the chat would have built,
 *  only when it has none yet (reviewer, 3 Dec 2026: given from a list, it was never chased) */
export async function planForNewOwner(admin: SupabaseClient, taskId: string, ownerId: string, assignerId: string) {
  const { count } = await admin.from('followups').select('id', { count: 'exact', head: true }).eq('task_id', taskId);
  if (count) return;
  const { data: t } = await admin.from('tasks').select('title, due_at, priority').eq('id', taskId).maybeSingle();
  const { data: ppl } = await admin.from('profiles').select('id, full_name, full_name_ar, locale').in('id', [ownerId, assignerId]);
  const owner = (ppl ?? []).find((p) => p.id === ownerId);
  const giver = (ppl ?? []).find((p) => p.id === assignerId);
  if (!t || !owner) return;
  const ar = owner.locale !== 'en' && owner.locale !== 'hi';
  const firstOf = (p?: { full_name: string; full_name_ar: string | null }) => (p ? ((ar ? p.full_name_ar : null) ?? p.full_name).split(' ')[0] : null);
  const plan = buildPlan({
    title: t.title as string,
    dueAt: (t.due_at as string | null) ?? null,
    ownerFirstName: firstOf(owner),
    ownerArabic: ar,
    self: ownerId === assignerId,
    assignerFirstName: firstOf(giver),
    priority: (t.priority as string | null) ?? null,
  });
  const { error } = await admin
    .from('followups')
    .insert(plan.map((s) => ({ task_id: taskId, recipient_id: ownerId, scheduled_at: s.at, channel: s.channel, message: s.message, status: 'scheduled' })));
  if (error) console.error('follow-up plan for new owner failed', error.message);
}
