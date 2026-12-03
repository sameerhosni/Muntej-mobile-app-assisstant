import { useQuery, type QueryClient } from '@tanstack/react-query';
import { localizeRows } from '@/lib/api/localize';
import type { Language } from '@/lib/i18n';
import { supabase } from '@/lib/supabase';
import type { Task, TaskPriority, TaskStatus } from '@/lib/api';
import { toError } from '@/features/capture/api';

// chat_messages and the chat RPCs (cancel_task, delete_task) are not in the generated
// database types yet. The untyped client stays inside this file; everything else uses the types below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = supabase as any;

export type ChatSource = 'voice' | 'text';
export type ChatAction = 'none' | 'created' | 'updated' | 'cancelled' | 'deleted';
export type MissingItem = 'owner' | 'due' | 'definition_of_done' | 'budget';

/** Task card snapshot the muntej-chat function stores on an assistant message (action created/updated). */
export type TaskSnapshot = {
  id: string;
  title: string;
  owner_id: string | null;
  owner_name: string | null;
  owner_reason: string | null;
  helper_name: string | null;
  due_at: string | null;
  priority: TaskPriority;
  definition_of_done: string | null;
  budget: string | null;
  status: TaskStatus;
  assigner_id?: string;
  missing: MissingItem[];
  /** the objective the task belongs to (title in the conversation language) */
  objective_id?: string | null;
  objective_title?: string | null;
  /** optional next steps, each a ready-to-send message */
  suggestions?: string[];
  /** the user asked to delete this task in the chat: show the delete confirmation */
  confirm_delete?: boolean;
  /** PROPOSAL: nothing has changed yet; the user must confirm proposed_patch */
  confirm_update?: boolean;
  proposed_patch?: ProposedPatch;
  proposed_owner_name?: string | null;
  /** title of proposed_patch.objective_id */
  proposed_objective_title?: string | null;
  /** the status was just changed in the chat: Undo (5 minutes) puts it back */
  undo_log_id?: string;
  /** hours of work, when known */
  estimate_hours?: number | null;
  /** Muntej's predicted finish when the card was made */
  prediction?: { at: string; confidence: number; late_days: number } | null;
  /** the receipt: Muntej's next scheduled check-in on it */
  next_check_at?: string | null;
  /** «مين المسؤول؟» in one tap (owner, 3 Dec 2026, option A): me first, then the people the task names */
  owner_options?: { id: string; name: string; self: boolean }[];
};

/** Fields Muntej may propose to change on a described (not focused) task. */
export type ProposedPatch = {
  due_at?: string | null;
  owner_id?: string | null;
  helper_id?: string | null;
  priority?: TaskPriority;
  title?: string;
  definition_of_done?: string | null;
  budget?: string | null;
  goal?: string | null;
  /** link the task to this objective */
  objective_id?: string;
  /** take the task out of its objective */
  unlink_objective?: true;
};

/** A task that might be the one the user described (several fit). */
export type Candidate = { id: string; title: string; owner_name: string | null; due_at: string | null };

/** Assistant payload when several tasks fit: no id; the user picks one and the message is re-sent with that focus. */
export type CandidatesPayload = {
  id?: undefined;
  candidates: Candidate[];
  original_message: string;
  suggestions?: string[];
};

/** Patch for upsert_person (only the keys that change; id for an existing person). */
export type OrgPatch = Record<string, unknown> & { id?: string };

/** A team change Muntej proposes ("add Reem under Khalid", "Noura left"): nothing is saved until Confirm. */
export type OrgProposal = {
  op: 'add' | 'update' | 'move' | 'status';
  person_id: string | null;
  person_name: string;
  patch: OrgPatch;
  /** ready-made lines in the conversation language, e.g. "Manager: Ahmed → Maha" */
  summary_lines: string[];
};

export type OrgProposalPayload = { id?: undefined; suggestions?: undefined; org_proposal: OrgProposal };
/** Stored on the "Done" message after a confirmed team change. */
export type OrgDonePayload = { id?: undefined; suggestions?: undefined; org_done: { person_id: string; person_name: string } };

export type ObjectiveOp = 'create' | 'update' | 'cancel' | 'distribute';

/** Patch for upsert_objective (only the keys that change; empty for cancel / distribute). */
export type ObjectivePatch = {
  title?: string;
  title_ar?: string;
  description?: string;
  owner_id?: string;
  start_at?: string;
  due_at?: string;
};

/** An objective change Muntej proposes ("new objective: …", "move X to April", "spread X's tasks"): nothing is saved until Confirm. */
export type ObjectiveProposal = {
  op: ObjectiveOp;
  /** null only for create */
  objective_id: string | null;
  /** display title in the conversation language */
  title: string;
  patch: ObjectivePatch;
  /** ready-made lines in the conversation language, e.g. "Ends: Thu 5 Mar 2026 → Tue 31 Mar 2026" */
  summary_lines: string[];
};

export type ObjectiveProposalPayload = { id?: undefined; suggestions?: undefined; objective_proposal: ObjectiveProposal };
/** Stored on the "Done" message after a confirmed objective change (count = tasks spread, for distribute). */
export type ObjectiveDonePayload = {
  id?: undefined;
  suggestions?: undefined;
  objective_done: { objective_id: string; title: string; op: ObjectiveOp; count?: number };
};

/** The same change on many tasks ("mark all my tasks done"): nothing changes until Apply. */
export type BulkChange = {
  kind: 'status' | 'due' | 'priority' | 'owner' | 'cancel' | 'delete';
  status?: 'done' | 'in_progress' | 'blocked' | 'reopen';
  due_at?: string;
  priority?: TaskPriority;
  owner_id?: string;
};
export type BulkItem = {
  id: string;
  title: string;
  owner_name: string | null;
  due_at: string | null;
  status: string;
  /** what it becomes: done / submitted (review) / in_progress / blocked / cancelled / deleted, or unchanged status */
  to_status: string;
};
export type BulkProposal = { change: BulkChange; label: string; items: BulkItem[]; skipped: number; review: number };
export type BulkDone = {
  /** null when nothing can be undone (delete) */
  log_id: string | null;
  kind: BulkChange['kind'] | 'brief';
  ok: number;
  submitted: number;
  failed: { title: string | null; error: string }[];
  undo_until: string;
  /** "Do all" on a team brief: one log per fix */
  log_ids?: string[];
  /** which brief rows these fixes came from */
  brief?: { source_id: string; keys: string[] };
};

/** A question about several people / tasks, answered as a small table. Muntej did the safe part (auto) by itself;
 *  action is the one change waiting for a tap. */
export type BriefStatus = 'late' | 'blocked' | 'overloaded' | 'at_risk' | 'unassigned' | 'on_track' | 'star';
export type BriefAction = {
  kind: 'owner' | 'due';
  task_id: string;
  owner_id: string | null;
  to_name: string | null;
  free_hours: number | null;
  due_at: string | null;
};
export type BriefRow = {
  key: string;
  status: BriefStatus;
  person_id: string | null;
  person_name: string | null;
  task_id: string | null;
  task_title: string | null;
  metric: string;
  note: string;
  auto: { kind: 'reminded' | 'checked_in'; at: string; now: boolean } | null;
  action: BriefAction | null;
};
export type Brief = { headline: string; rows: BriefRow[] };

/** Fields of a new task Muntej held back to ask first (several people / looks like a duplicate). */
export type HeldTask = Record<string, unknown> & { title: string; owner_id: string | null };
export type PeopleChoice = { task: HeldTask; people: { id: string; name: string | null }[]; can_share: boolean };
export type Duplicate = {
  task: HeldTask;
  existing: { id: string; title: string; owner_name: string | null; due_at: string | null; status: string };
  /** what "Update the existing one" changes on it */
  patch: ProposedPatch;
};
export type CreatedItem = { id: string; title: string; owner_name: string | null; due_at: string | null };

/** A repeating schedule Muntej proposes ("standup every Monday 10:00"): nothing is saved until Confirm. */
export type RecurringProposal = {
  op: 'create' | 'update';
  recurring_id: string | null;
  title: string;
  patch: Record<string, unknown>;
  /** ready-made lines in the conversation language (schedule, owner, …) */
  summary_lines: string[];
};

type NoTask = { id?: undefined; suggestions?: undefined };
export type RecurringProposalPayload = NoTask & { recurring_proposal: RecurringProposal };
export type RecurringDonePayload = NoTask & { recurring_done: { id: string; title: string; next_due_at: string | null } };
export type BulkProposalPayload = NoTask & { bulk_proposal: BulkProposal };
export type BulkDonePayload = NoTask & { bulk_done: BulkDone };
export type BriefPayload = { id?: undefined; suggestions?: string[]; brief: Brief };
/** a too-general task: Muntej asks ONE short question first; suggestions are likely answers to tap */
export type ClarifyPayload = { id?: undefined; suggestions: string[]; clarify: true };
export type UndoDonePayload = NoTask & { undo_done: { log_id: string; log_ids?: string[] } };
export type PeopleChoicePayload = NoTask & { people_choice: PeopleChoice };
export type DuplicatePayload = NoTask & { duplicate: Duplicate };
export type CreatedListPayload = NoTask & { created_list: CreatedItem[] };

export type ChatPayload =
  | TaskSnapshot
  | CandidatesPayload
  | OrgProposalPayload
  | OrgDonePayload
  | ObjectiveProposalPayload
  | ObjectiveDonePayload
  | BulkProposalPayload
  | BulkDonePayload
  | UndoDonePayload
  | PeopleChoicePayload
  | DuplicatePayload
  | CreatedListPayload
  | RecurringProposalPayload
  | RecurringDonePayload
  | BriefPayload
  | ClarifyPayload;

/** payload field of one card kind, or null */
export function payloadPart<
  K extends 'bulk_proposal' | 'bulk_done' | 'undo_done' | 'people_choice' | 'duplicate' | 'created_list' | 'recurring_proposal' | 'recurring_done' | 'brief',
>(
  p: ChatPayload | null | undefined,
  key: K,
): Extract<ChatPayload, Record<K, unknown>>[K] | null {
  if (!p || !(key in p)) return null;
  return ((p as Record<string, unknown>)[key] ?? null) as Extract<ChatPayload, Record<K, unknown>>[K] | null;
}

async function invokeChat(body: Record<string, unknown>): Promise<ChatMessage[]> {
  const { data, error } = await supabase.functions.invoke<{ messages: ChatMessage[] }>('muntej-chat', { body });
  if (error) throw await toError(error);
  return localizeRows(data?.messages ?? [], ['content']);
}

/** Apply on a bulk preview: only the ticked tasks. Returns the stored result message. */
/** cardId (every card tap): the message the card is on, so the result lands in that card’s own chat */
export function applyBulkChange(ids: string[], change: BulkChange, lang: Language, cardId: string) {
  return invokeChat({ apply_bulk: { ids, change }, lang, card_id: cardId });
}

/** Confirm on a recurring card: saves the schedule (the first task may be created right away). */
export function confirmRecurring(recurringId: string | null, patch: Record<string, unknown>, lang: Language, cardId: string) {
  return invokeChat({ apply_recurring: { recurring_id: recurringId, patch }, lang, card_id: cardId });
}

/** One tap / "Do all" on a team brief: the rows' fixes (move to someone / 2 more days). */
export function applyBriefFixes(sourceId: string, rows: BriefRow[], lang: Language) {
  const items = rows
    .filter((r) => r.action)
    .map((r) => ({ key: r.key, kind: r.action!.kind, task_id: r.action!.task_id, owner_id: r.action!.owner_id, due_at: r.action!.due_at }));
  return invokeChat({ apply_brief: { source_id: sourceId, items }, lang, card_id: sourceId });
}

/** Undo every fix of one "Do all" tap. */
export function undoTaskChanges(logIds: string[], lang: Language, cardId: string) {
  return invokeChat({ undo_log_ids: logIds, lang, card_id: cardId });
}

/** Undo a status / bulk change (the server allows 5 minutes). */
export function undoTaskChange(logId: string, lang: Language, cardId: string) {
  return invokeChat({ undo_log_id: logId, lang, card_id: cardId });
}

/** A choice on a people / duplicate card: create without asking again. */
export function createHeldTask(
  task: HeldTask,
  opts: { owner_ids?: string[]; mode?: 'separate' | 'shared'; force?: boolean },
  lang: Language,
  cardId: string,
) {
  return invokeChat({ apply_create: { task, ...opts }, lang, card_id: cardId });
}

export function objectiveProposal(p: ChatPayload | null | undefined): ObjectiveProposal | null {
  return p && 'objective_proposal' in p && p.objective_proposal ? p.objective_proposal : null;
}

export function objectiveDone(p: ChatPayload | null | undefined): ObjectiveDonePayload['objective_done'] | null {
  return p && 'objective_done' in p && p.objective_done ? p.objective_done : null;
}

export function isCandidates(p: ChatPayload | null | undefined): p is CandidatesPayload {
  return !!p && Array.isArray((p as CandidatesPayload).candidates);
}

export function orgProposal(p: ChatPayload | null | undefined): OrgProposal | null {
  return p && 'org_proposal' in p && p.org_proposal ? p.org_proposal : null;
}

export function orgDone(p: ChatPayload | null | undefined): OrgDonePayload['org_done'] | null {
  return p && 'org_done' in p && p.org_done ? p.org_done : null;
}

/** The task card snapshot on a message, if it has one. */
export function taskSnapshot(p: ChatPayload | null | undefined): TaskSnapshot | null {
  return p && !isCandidates(p) && typeof p.id === 'string' ? p : null;
}

export type ChatMessage = {
  id: string;
  profile_id: string;
  role: 'user' | 'assistant';
  content: string;
  task_id: string | null;
  action: ChatAction;
  payload: ChatPayload | null;
  chat_id: string | null;
  /** «مو هذي» on its card */
  refused_at?: string | null;
  created_at: string;
};

/** Current state of a task shown in the chat, so cards reflect edits/undo made after the snapshot. */
export type LiveTask = Pick<
  Task,
  'id' | 'title' | 'owner_id' | 'helper_id' | 'due_at' | 'priority' | 'definition_of_done' | 'budget' | 'goal' | 'status'
>;

export type LiveTaskRow = LiveTask & { assigner_id: string; closes_itself?: boolean };

/** N3: what happens when it's finished — the giver's choice (false = «أراجعها أنا», true = «تنقفل لحالها») */
export async function setClosesItself(taskId: string, value: boolean): Promise<void> {
  const { error } = await untyped.from('tasks').update({ closes_itself: value }).eq('id', taskId);
  if (error) throw new Error(error.message);
}
/** gone = task ids the chat mentions that no longer exist (deleted) */
/** more = older messages exist */
export type ChatData = { messages: ChatMessage[]; tasks: Record<string, LiveTaskRow>; gone: string[]; more: boolean };

/** every chat query (one chat, the list): what a change refreshes */
export const chatKey = ['chat'] as const;
export const CHAT_PAGE = 60;

export async function fetchChat(chatId: string, limit = CHAT_PAGE): Promise<ChatData> {
  const { data, error } = await untyped
    .from('chat_messages')
    .select('*')
    .eq('chat_id', chatId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  const messages = await localizeRows(((data ?? []) as ChatMessage[]).reverse(), ['content']);

  // payload.id survives a delete (task_id is set to null when the task row goes)
  const ids = [...new Set(messages.map((m) => taskSnapshot(m.payload)?.id ?? m.task_id).filter((x): x is string => !!x))];
  const tasks: Record<string, LiveTaskRow> = {};
  let gone: string[] = [];
  if (ids.length) {
    const res = await untyped
      .from('tasks')
      .select('id, title, owner_id, helper_id, assigner_id, due_at, priority, definition_of_done, budget, goal, status, closes_itself')
      .in('id', ids);
    // live state is a nice-to-have: the cards fall back to their snapshot if this fails
    if (!res.error) {
      for (const t of (res.data ?? []) as LiveTaskRow[]) tasks[t.id] = t;
      gone = ids.filter((id) => !tasks[id]);
    }
  }
  return { messages, tasks, gone, more: messages.length >= limit };
}

/** One of the signed-in person's chats with Muntej (oldest first, the last `limit`). */
export function useChat(chatId: string | null, limit: number) {
  return useQuery({
    queryKey: [...chatKey, chatId, limit],
    enabled: !!chatId,
    queryFn: () => fetchChat(chatId!, limit),
    // «اعرض الأقدم» keeps what is on screen while it loads; another chat never shows this one's words
    placeholderData: (prev, q) => (q?.queryKey[1] === chatId ? prev : undefined),
  });
}

/** Sends one message; returns the stored [user, assistant] rows.
 *  focusTaskId: the chat is locked on that task, so the server changes it directly. */
/** no answer from Saree3 in time: the screen offers to send it again (owner, 30 Nov 2026: "reliable") */
export class ChatTimeoutError extends Error {
  constructor() {
    super('timeout');
  }
}
export const CHAT_TIMEOUT_MS = 45_000;

/** where: the chat it belongs to, or the setup chats (kept together in «البداية»). None = the newest chat */
export async function sendChat(message: string, source: ChatSource, focusTaskId?: string | null, where: { chatId?: string; setup?: boolean } = {}): Promise<ChatMessage[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(new ChatTimeoutError()), CHAT_TIMEOUT_MS);
  });
  const { data, error } = await Promise.race([
    supabase.functions.invoke<{ messages: ChatMessage[] }>('muntej-chat', {
      body: {
        message,
        source,
        ...(focusTaskId ? { focus_task_id: focusTaskId } : {}),
        ...(where.chatId ? { chat_id: where.chatId } : where.setup ? { setup: true } : {}),
      },
    }),
    late,
  ]).finally(() => clearTimeout(timer));
  if (error) throw await toError(error);
  return data?.messages ?? [];
}

/** «🙋 عندي» from a list (no chat card): the same server path as the chat, so the follow-up plan is built (R185) */
export async function setTaskOwner(taskId: string, ownerId: string, lang: Language): Promise<void> {
  const { error } = await supabase.functions.invoke('muntej-chat', { body: { apply: { task_id: taskId, patch: { owner_id: ownerId }, if_unowned: true }, lang } });
  if (error) throw await toError(error);
}

/** Applies a proposed change the user confirmed; returns the one stored assistant row. */
export async function confirmChange(taskId: string, patch: ProposedPatch, lang: Language, cardId: string, ifUnowned = false): Promise<ChatMessage[]> {
  const { data, error } = await supabase.functions.invoke<{ messages: ChatMessage[] }>('muntej-chat', {
    body: { apply: { task_id: taskId, patch, ...(ifUnowned ? { if_unowned: true } : {}) }, lang, card_id: cardId },
  });
  if (error) throw await toError(error);
  return data?.messages ?? [];
}

/** Saves a team change the user confirmed (upsert_person runs as them and enforces permissions).
 *  Throws with the server's readable reason ("You can only change people in your own team"). */
export async function confirmOrg(patch: OrgPatch, lang: Language, cardId: string): Promise<ChatMessage[]> {
  const { data, error } = await supabase.functions.invoke<{ messages: ChatMessage[] }>('muntej-chat', {
    body: { apply_org: { patch }, lang, card_id: cardId },
  });
  if (error) throw await toError(error);
  return data?.messages ?? [];
}

/** Saves an objective change the user confirmed (upsert_objective / cancel_objective / distribute_tasks run as them).
 *  Throws with the server's readable reason ("Only the objective owner, its creator or their manager can change it"). */
export async function confirmObjective(
  op: ObjectiveOp,
  objectiveId: string | null,
  patch: ObjectivePatch,
  lang: Language,
  cardId: string,
): Promise<ChatMessage[]> {
  const { data, error } = await supabase.functions.invoke<{ messages: ChatMessage[] }>('muntej-chat', {
    body: { apply_objective: { op, objective_id: objectiveId, patch }, lang, card_id: cardId },
  });
  if (error) throw await toError(error);
  return data?.messages ?? [];
}

/** Query keys whose data changes when an objective is saved (its tasks may be re-timed too). */
export function invalidateObjectiveData(qc: QueryClient) {
  return Promise.all([
    // same prefix as objectiveKeys.all in src/features/objectives/api.ts
    qc.invalidateQueries({ queryKey: ['objectives'] }),
    qc.invalidateQueries({ queryKey: ['tasks'] }),
    qc.invalidateQueries({ queryKey: ['homeStats'] }),
    qc.invalidateQueries({ queryKey: ['activity'] }),
  ]);
}

/** Query keys whose data changes when a team change is saved. */
export function invalidateTeamData(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: ['team'] }),
    qc.invalidateQueries({ queryKey: ['me'] }),
    qc.invalidateQueries({ queryKey: ['org'] }),
    qc.invalidateQueries({ queryKey: ['activity'] }),
  ]);
}

/** Puts freshly returned rows into the cache right away (before the refetch lands). */
export function appendToChat(qc: QueryClient, rows: ChatMessage[]) {
  const chatId = rows.find((r) => r.chat_id)?.chat_id;
  if (!chatId) return;
  // the chat the rows belong to, whichever one is on screen now
  qc.setQueriesData<ChatData>({ queryKey: [...chatKey, chatId] }, (old) => {
    const known = new Set((old?.messages ?? []).map((m) => m.id));
    return {
      messages: [...(old?.messages ?? []), ...rows.filter((r) => !known.has(r.id))],
      tasks: old?.tasks ?? {},
      gone: old?.gone ?? [],
      more: old?.more ?? false,
    };
  });
}

/** Mark a task done / reopen it (set_task_status). Done by its owner → 'submitted' (goes to the assigner, or to the
 *  owner's own manager when they gave it to themselves — managers too); by the assigner or a manager above → 'done'.
 *  Only someone with no manager closes their own task directly. */
export async function setTaskStatus(taskId: string, status: 'done' | 'reopen' | 'in_progress' | 'blocked'): Promise<string> {
  const { data, error } = await untyped.rpc('set_task_status', { p_task: taskId, p_status: status });
  if (error) throw new Error(error.message);
  return data as string;
}

/** Undo right after creating it (10-second window): cancelled, follow-ups stopped, and the owner is never told. */
export async function undoNewTask(taskId: string): Promise<void> {
  const { error } = await untyped.rpc('undo_chat_task', { p_task: taskId });
  if (error) throw new Error(error.message);
}

/** Cancel: the task stays (status cancelled) and its pending follow-ups stop. */
export async function cancelTask(taskId: string): Promise<void> {
  const { error } = await untyped.rpc('cancel_task', { p_task: taskId });
  if (error) throw new Error(error.message);
}

/** «رجّعها»: brings a cancelled task back as it was (status and the follow-ups still ahead); returns the status */
export async function restoreTask(taskId: string): Promise<string> {
  const { data, error } = await untyped.rpc('restore_task', { p_task: taskId });
  if (error) throw new Error(error.message);
  return data as string;
}

/** the doer of a task someone else gave: asks the giver to cancel it */
export async function askToCancel(taskId: string, reason?: string): Promise<void> {
  const { error } = await untyped.rpc('ask_to_cancel', { p_task: taskId, p_reason: reason?.trim() || null });
  if (error) throw new Error(error.message);
}

/** «خلّها»: the giver keeps a task the doer asked to cancel; the doer is told to carry on */
export async function keepTask(taskId: string): Promise<number> {
  const { data, error } = await untyped.rpc('keep_task', { p_task: taskId });
  if (error) throw new Error(error.message);
  return (data as number) ?? 0;
}

/** Delete: removes the task for good (only its assigner or the owner's manager may). */
export async function deleteTask(taskId: string): Promise<void> {
  const { error } = await untyped.rpc('delete_task', { p_task: taskId });
  if (error) throw new Error(error.message);
}

/** Query keys whose data changes when the chat creates, updates or cancels a task. */
export function invalidateTaskData(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: ['tasks'] }),
    qc.invalidateQueries({ queryKey: ['homeStats'] }),
    qc.invalidateQueries({ queryKey: ['activity'] }),
    // the one «يحتاجك» list (its number drops the moment something is settled)
    qc.invalidateQueries({ queryKey: ['needsYouItems'] }),
    qc.invalidateQueries({ queryKey: ['needsYouAsks'] }),
  ]);
}

/** What a card shows: the snapshot, overridden by the task's live state when we have it. */
export type CardTask = {
  id: string;
  title: string;
  owner_id: string | null;
  owner_name: string | null;
  owner_reason: string | null;
  helper_id: string | null;
  helper_name: string | null;
  due_at: string | null;
  priority: TaskPriority;
  definition_of_done: string | null;
  budget: string | null;
  goal: string | null;
  status: TaskStatus;
  assigner_id: string | null;
  missing: MissingItem[];
  closes_itself?: boolean;
};

export function mergeTask(snap: TaskSnapshot, live?: LiveTaskRow): CardTask {
  if (!live) return { ...snap, helper_id: null, goal: null, assigner_id: snap.assigner_id ?? null };
  const sameOwner = live.owner_id === snap.owner_id;
  const missing: MissingItem[] = [];
  if (!live.owner_id) missing.push('owner');
  if (!live.due_at) missing.push('due');
  if (!live.definition_of_done) missing.push('definition_of_done');
  // budget is optional (owner, 8 Nov): never listed as missing
  return {
    id: snap.id,
    title: live.title,
    owner_id: live.owner_id,
    owner_name: sameOwner ? snap.owner_name : null,
    owner_reason: sameOwner ? snap.owner_reason : null,
    helper_id: live.helper_id,
    helper_name: live.helper_id ? snap.helper_name : null,
    due_at: live.due_at,
    priority: live.priority,
    definition_of_done: live.definition_of_done,
    budget: live.budget,
    goal: live.goal,
    status: live.status,
    assigner_id: live.assigner_id,
    missing,
    closes_itself: !!live.closes_itself,
  };
}
