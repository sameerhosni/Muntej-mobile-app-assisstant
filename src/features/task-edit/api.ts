// «✏️ عدّل المهمة» (owner, 7 Dec 2026): who may edit a task now, and the one save path (edit_task — the same function the
// chat's changes go through, so the plan, the hand-over checks, the doer's line and the log are the same).
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';

// the edit functions aren't in the generated types yet
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = supabase as any;

export type EditField = 'title' | 'description' | 'due_at' | 'priority' | 'definition_of_done' | 'proof_required' | 'owner_id' | 'helper_id';
export type ProofKind = 'none' | 'any' | 'file' | 'image' | 'link';

export type EditableTask = {
  id: string;
  title: string;
  description: string | null;
  due_at: string | null;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  definition_of_done: string | null;
  proof_required: ProofKind | null;
  owner_id: string | null;
  helper_id: string | null;
  assigner_id: string | null;
  status: string;
};

export type EditResult = { result: 'ok' | 'same' | 'moved_on'; log_id?: string; field?: string; self_ar?: string; self_en?: string };

/** the giver / above the doer / an admin, while it isn't waiting for review or closed (and the feature is on for them) */
export function useCanEditTask(taskId: string | undefined, status: string | undefined) {
  return (
    useQuery({
      queryKey: ['canEditTask', taskId, status],
      enabled: !!taskId,
      staleTime: 60_000,
      queryFn: async () => {
        const { data, error } = await untyped.rpc('can_edit_task', { p_task: taskId });
        if (error) throw new Error(error.message);
        return data === true;
      },
    }).data === true
  );
}

/** the task as it is written (not translated for the reader): what the form starts from */
export function useEditableTask(taskId: string | undefined) {
  return useQuery({
    queryKey: ['editableTask', taskId],
    enabled: !!taskId,
    queryFn: async (): Promise<EditableTask> => {
      const { data, error } = await untyped
        .from('tasks')
        .select('id, title, description, due_at, priority, definition_of_done, proof_required, owner_id, helper_id, assigner_id, status')
        .eq('id', taskId)
        .single();
      if (error) throw new Error(error.message);
      return data as EditableTask;
    },
  });
}

/** saves only what changed; `base` is what the form started from, so a change made meanwhile is never overwritten (R199) */
export async function editTask(taskId: string, patch: Partial<Record<EditField, string | null>>, base: Partial<Record<EditField, string | null>>): Promise<EditResult> {
  const { data, error } = await untyped.rpc('edit_task', { p_task: taskId, patch: { ...patch, base, from: 'screen' } });
  if (error) throw new Error(error.message);
  return data as EditResult;
}

/** «↩️ تراجع» right after saving (5 minutes, while nobody changed it since) */
export async function undoEdit(logId: string): Promise<void> {
  const { error } = await untyped.rpc('undo_task_changes', { p_log: logId });
  if (error) throw new Error(error.message);
}
