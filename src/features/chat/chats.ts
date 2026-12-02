// The person's chats with Muntej: one per subject, plus one for WhatsApp and one for the setup
// (supabase/migrations/20261202090000_chats.sql). Which chat a screen opens is decided here.
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = supabase as any;

export type ChatRow = { id: string; kind: 'app' | 'whatsapp' | 'setup'; title: string | null; last_at: string; waiting: boolean };

/** away longer than this: the chat starts fresh, the last one is a tap away (owner, 2 Dec 2026) */
export const FRESH_AFTER_MS = 4 * 3_600_000;

export const chatsKey = ['chat', 'list'] as const;

export async function fetchChats(): Promise<ChatRow[]> {
  const { data, error } = await untyped.rpc('my_chats');
  if (error) throw new Error(error.message);
  return (data ?? []) as ChatRow[];
}

export function useChats() {
  return useQuery({ queryKey: chatsKey, queryFn: fetchChats });
}

/** RFC 4122 v4 (no uuid package in the app) */
export function newChatId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** opened from a task: that task's own chat. Otherwise the last chat while it's recent, else a new one.
 *  A failed lookup never blocks the person: a new chat. */
export async function chatToOpen(focus: string | null): Promise<string> {
  try {
    if (focus) {
      const { data } = await untyped
        .from('chat_messages')
        .select('chat_id, chats!inner(kind)')
        .eq('task_id', focus)
        .eq('chats.kind', 'app')
        .order('created_at', { ascending: false })
        .limit(1);
      return (data?.[0]?.chat_id as string | undefined) ?? newChatId();
    }
    const last = (await fetchChats()).find((c) => c.kind === 'app');
    return last && Date.now() - Date.parse(last.last_at) < FRESH_AFTER_MS ? last.id : newChatId();
  } catch {
    return newChatId();
  }
}

/** «مو هذي» is remembered: a refused card doesn't come back when its chat is opened again */
export function refuseCard(messageId: string) {
  return Promise.resolve(untyped.rpc('refuse_card', { p_message: messageId })).catch(() => {});
}

/** «موضوع جديد» / «محادثة جديدة» typed or said: the rest (after «:») is the first message of the new chat; null = not that */
export function asksNewChat(text: string): string | null {
  const m = /^(?:(?:محادثة|محادثه|موضوع)\s+جديد[ةه]?|new\s+(?:chat|topic|subject))\s*(?:[:،,.!؟-]\s*([\s\S]*))?$/i.exec(text.trim());
  return m ? (m[1] ?? '').trim() : null;
}

/** the day in Riyadh, for day lines and groups */
export const dayKey = (ms: number) => new Date(ms + 3 * 3_600_000).toISOString().slice(0, 10);
