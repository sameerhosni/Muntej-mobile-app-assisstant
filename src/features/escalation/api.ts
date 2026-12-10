// The escalation matrix + snooze (backlog 3.00b): reads (task_escalations / task_snoozes, RLS: whoever can see the task)
// and the server actions (answer_escalation, snooze_task, set_escalation_settings), all decided on the server.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { invalidateTaskData } from '@/features/chat/api';
import { featureUsed } from '@/features/launch/launch';

// the new tables and functions aren't in the generated types yet
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = supabase as any;

export type EscalationInfo = { level: 1 | 2 | 3; due_at: string; owner_id: string; reason?: string; next_en?: string | null; next_ar?: string | null; next_role?: string | null };

/** a decision that is a late-task card (it carries details.escalation) */
export function escalationOf(d: { details?: unknown } | null | undefined): EscalationInfo | null {
  const e = (d?.details as { escalation?: EscalationInfo } | null | undefined)?.escalation;
  return e && typeof e === 'object' && [1, 2, 3].includes(Number(e.level)) ? { ...e, level: Number(e.level) as 1 | 2 | 3 } : null;
}

export type EscalationChoice = 'more_time' | 'move' | 'escalate' | 'mine' | 'ask' | 'close' | 'cancel';
export type EscalationResult = { result: string; due_at?: string; to?: string | null; at?: string; alert_id?: string | null; log_id?: string | null; told?: boolean };

/** the proof Muntej found that the task is done (the open note, on the card itself — owner, 10 Dec 2026) */
export type CardEvidence = { id: string; source: string; quote: string; said_by: string | null; said_at: string | null; link: string | null; where_ar: string; where_en: string; day_ar: string; day_en: string };
export function evidenceOf(d: { details?: unknown } | null | undefined): CardEvidence | null {
  const e = (d?.details as { evidence?: CardEvidence } | null | undefined)?.evidence;
  return e && typeof e === 'object' && typeof e.quote === 'string' && e.quote ? e : null;
}

export function useEscalationActions() {
  const qc = useQueryClient();
  return {
    /** a card's answer: the server re-reads the card and the task first (R133) and says what it did */
    answer: async (decisionId: string, choice: EscalationChoice, owner?: string | null): Promise<EscalationResult> => {
      try {
        const { data, error } = await untyped.rpc('answer_escalation', { p_decision: decisionId, p_choice: choice, p_owner: owner ?? null });
        if (error) throw new Error(error.message);
        const r = (data ?? { result: '' }) as EscalationResult;
        if (['more_time', 'moved', 'escalate', 'mine', 'asked', 'closed_now', 'review', 'cancelled'].includes(r.result)) featureUsed('escalation');
        return r;
      } catch (e) {
        console.error('escalation answer failed:', e instanceof Error ? e.message : String(e));
        throw e;
      } finally {
        // the card shows what happened at once (R165); it leaves the lists a moment later, so the line can be read
        // (a close or a cancel stays 8 s, long enough for its «تراجع» / «رجّعها», as the cancel line elsewhere)
        setTimeout(() => {
          for (const key of ['decisions', 'needsYouItems', 'taskLadder', 'doneEvidence']) void qc.invalidateQueries({ queryKey: [key] });
          void invalidateTaskData(qc);
        }, choice === 'close' || choice === 'cancel' ? 8000 : 3500);
      }
    },
    /** «تراجع» after the card's close (7 days, only while nobody acted since) or «رجّعها» after its cancel: the card comes back */
    /** returns restore_task's status after «رجّعها» ('done' when it had finished meanwhile), else null */
    undo: async (what: { log?: string | null; cancelledTask?: string | null }): Promise<string | null> => {
      try {
        const { data, error } = what.log
          ? await untyped.rpc('undo_task_changes', { p_log: what.log })
          : await untyped.rpc('restore_task', { p_task: what.cancelledTask });
        if (error) throw new Error(error.message);
        return what.log ? null : ((data as string | null) ?? null);
      } finally {
        for (const key of ['decisions', 'needsYouItems', 'taskLadder', 'doneEvidence']) void qc.invalidateQueries({ queryKey: [key] });
        void invalidateTaskData(qc);
      }
    },
    /** «🔕 ذكّرني بعدين»: 2 hours or the next working morning 8:00 */
    snooze: async (taskId: string, choice: '2h' | 'tomorrow'): Promise<{ result: string; until?: string; left?: number }> => {
      try {
        const { data, error } = await untyped.rpc('snooze_task', { p_task: taskId, p_choice: choice });
        if (error) throw new Error(error.message);
        const r = (data ?? { result: '' }) as { result: string; until?: string; left?: number };
        if (r.result === 'snoozed') featureUsed('escalation');
        return r;
      } catch (e) {
        console.error('snooze failed:', e instanceof Error ? e.message : String(e));
        throw e;
      } finally {
        void qc.invalidateQueries({ queryKey: ['taskLadder', taskId] });
      }
    },
  };
}

export type SnoozeState = { offered: boolean; allowed: boolean; left: number; until: string | null; two_hours: string; tomorrow: string };
export type LadderStep = { id: string; level: number; to_id: string; reason: string; taken_by: string | null; created_at: string; due_at: string; owner_id: string; decision_id: string | null };
export type SnoozeRow = { id: string; profile_id: string; choice: string; until: string; created_at: string };

/** one task's ladder: its steps, its snoozes, my own snooze state, and a card waiting on me */
export function useTaskLadder(taskId: string | undefined, meId: string | undefined) {
  return useQuery({
    queryKey: ['taskLadder', taskId, meId],
    enabled: !!taskId && !!meId,
    queryFn: async () => {
      const [steps, snoozes, state, cards] = await Promise.all([
        untyped.from('task_escalations').select('id, level, to_id, reason, taken_by, created_at, due_at, owner_id, decision_id').eq('task_id', taskId).order('created_at'),
        untyped.from('task_snoozes').select('id, profile_id, choice, until, created_at').eq('task_id', taskId).order('created_at', { ascending: false }).limit(20),
        untyped.rpc('snooze_state', { p_task: taskId }),
        untyped
          .from('decisions')
          .select('id, title, title_ar, recommendation, recommendation_ar, recommendation_reason, details, task_id, created_at')
          .eq('task_id', taskId)
          .eq('manager_id', meId)
          .eq('status', 'pending'),
      ]);
      for (const r of [steps, snoozes, cards]) if (r.error) throw new Error(r.error.message);
      return {
        steps: (steps.data ?? []) as LadderStep[],
        snoozes: (snoozes.data ?? []) as SnoozeRow[],
        state: (state.data ?? null) as SnoozeState | null,
        cards: ((cards.data ?? []) as EscalationCardRow[]).filter((d) => !!escalationOf(d)),
      };
    },
  });
}

export type EscalationCardRow = {
  id: string;
  task_id: string | null;
  title: string;
  title_ar: string | null;
  recommendation: string | null;
  recommendation_ar: string | null;
  recommendation_reason: string | null;
  details: Record<string, unknown> | null;
  created_at: string;
};

export type EscalationSettings = { l2_days: number; l3_days: number; max_new_dates: number; contact_id: string | null; can_edit: boolean };

export function useEscalationSettings(enabled = true) {
  return useQuery({
    queryKey: ['escalationSettings'],
    enabled,
    queryFn: async (): Promise<EscalationSettings | null> => {
      const { data, error } = await untyped.rpc('escalation_settings');
      if (error) throw new Error(error.message);
      return (data ?? null) as EscalationSettings | null;
    },
  });
}

export async function saveEscalationSettings(s: { l2: number; l3: number; max: number; contact: string | null }): Promise<EscalationSettings> {
  const { data, error } = await untyped.rpc('set_escalation_settings', { p_l2: s.l2, p_l3: s.l3, p_max: s.max, p_contact: s.contact });
  if (error) {
    console.error('escalation settings failed:', error.message);
    throw new Error(error.message);
  }
  return data as EscalationSettings;
}

/** the late card's proof and «✓ خلصت، قفّلها» / «✕ ألغ المهمة» (testers first until the live release, R69) */
export function useLateCardCloseOn() {
  return (
    useQuery({
      queryKey: ['featureOn', 'late_card_close'],
      queryFn: async () => (await untyped.rpc('feature_on', { p_key: 'late_card_close' })).data === true,
      staleTime: 5 * 60_000,
    }).data === true
  );
}

/** is the escalation feature on for me (testers first) */
export function useEscalationOn() {
  return (
    useQuery({
      queryKey: ['featureOn', 'escalation'],
      queryFn: async () => (await untyped.rpc('feature_on', { p_key: 'escalation' })).data === true,
      staleTime: 5 * 60_000,
    }).data === true
  );
}
