// «✓ يبان إنها خلصت» (owner, 4 Dec 2026): the notes Muntej raised (table done_evidence, written only by the server;
// RLS: the seats on the task) and their two answers (answer_done_evidence, as the signed-in seat).
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { invalidateTaskData } from '@/features/chat/api';
import { featureUsed } from '@/features/launch/launch';

// done_evidence isn't in the generated types yet
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = supabase as any;

export type EvidenceNote = {
  id: string;
  task_id: string;
  /** the seat it was found for (the doer, or the giver whose mailbox showed it): may answer it */
  profile_id: string;
  source: string;
  quote: string;
  said_by: string | null;
  said_at: string | null;
  link: string | null;
  state: 'open' | 'closed' | 'review' | 'rejected' | 'undone' | 'stale';
  decided_by: string | null;
  decided_at: string | null;
  log_id: string | null;
  created_at: string;
};

const COLS = 'id, task_id, profile_id, source, quote, said_by, said_at, link, state, decided_by, decided_at, log_id, created_at';
export const EVIDENCE_KEY = ['doneEvidence'] as const;

/** the note on one task: the open one, else the newest decided in the last 7 days (its «تراجع») */
export function useTaskEvidence(taskId: string | undefined) {
  return useQuery({
    queryKey: [...EVIDENCE_KEY, 'task', taskId],
    enabled: !!taskId,
    queryFn: async (): Promise<EvidenceNote | null> => {
      const { data, error } = await untyped
        .from('done_evidence')
        .select(COLS)
        .eq('task_id', taskId)
        .gte('created_at', new Date(Date.now() - 30 * 86_400_000).toISOString())
        .order('created_at', { ascending: false })
        .limit(5);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as EvidenceNote[];
      const week = Date.now() - 7 * 86_400_000;
      return rows.find((n) => n.state === 'open') ?? rows.find((n) => (n.state === 'closed' || n.state === 'review') && !!n.decided_at && Date.parse(n.decided_at) > week) ?? null;
    },
  });
}

/** every open note this seat can answer (for «يحتاجك»; the shared list needs_you_items decides which count) */
export function useOpenEvidence(enabled = true) {
  return useQuery({
    queryKey: [...EVIDENCE_KEY, 'open'],
    enabled,
    queryFn: async (): Promise<EvidenceNote[]> => {
      const { data, error } = await untyped.from('done_evidence').select(COLS).eq('state', 'open').order('created_at', { ascending: false }).limit(30);
      if (error) throw new Error(error.message);
      return (data ?? []) as EvidenceNote[];
    },
  });
}

/** the task leaves open lists and counts on the same frame (R164, R165): its cached row changes before the server call */
function markTask(qc: QueryClient, taskId: string, status: string) {
  const put = (row: unknown) => (row && typeof row === 'object' && (row as { id?: string }).id === taskId ? { ...(row as object), status } : row);
  qc.setQueriesData({ queryKey: ['tasks'] }, (old: unknown) => (Array.isArray(old) ? old.map(put) : put(old)));
}

export type EvidenceResult = { result: string; log_id?: string | null };

export function useEvidenceActions() {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: EVIDENCE_KEY });
    void invalidateTaskData(qc);
  };
  return {
    /** «قفّلها ✓» / «لا، باقية»: the reply says only what the server did (R133) */
    answer: async (note: EvidenceNote, answer: 'close' | 'keep'): Promise<EvidenceResult> => {
      // closing: off the open lists at once (it may come back as «للمراجعة», the server says which)
      if (answer === 'close') markTask(qc, note.task_id, 'submitted');
      qc.setQueriesData({ queryKey: [...EVIDENCE_KEY, 'open'] }, (old: unknown) => (Array.isArray(old) ? (old as EvidenceNote[]).filter((n) => n.id !== note.id) : old));
      try {
        const { data, error } = await untyped.rpc('answer_done_evidence', { p_note: note.id, p_answer: answer });
        if (error) throw new Error(error.message);
        const r = (data ?? { result: '' }) as EvidenceResult;
        if (r.result === 'done') markTask(qc, note.task_id, 'done');
        if (r.result === 'done' || r.result === 'submitted' || r.result === 'kept') featureUsed('done_evidence');
        return r;
      } catch (e) {
        console.error('done evidence answer failed:', e instanceof Error ? e.message : String(e));
        throw e;
      } finally {
        refresh();
      }
    },
    /** «↩️ تراجع» for 7 days, only while nobody acted since (undo_task_changes refuses otherwise — R108) */
    undo: async (logId: string) => {
      try {
        const { error } = await untyped.rpc('undo_task_changes', { p_log: logId });
        if (error) throw new Error(error.message);
      } finally {
        refresh();
      }
    },
  };
}
