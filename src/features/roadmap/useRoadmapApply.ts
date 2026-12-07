// Writes for screen 24: apply a roadmap suggestion to a task, and undo it again from the same card.
// A new due date goes through edit_task (owner, 7 Dec 2026: one path for every edit — the plan moves, the doer gets one
// «✏️ … غيّر موعد …» line, logged with undo; its undo is undo_task_changes, 5 minutes). A forecast date only (not the
// due date) is written here with its own 'roadmap_adjusted' log, as before.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import i18n from '@/lib/i18n';
import { supabase } from '@/lib/supabase';
import { fmtDate, type Suggestion } from './model';
import { NS } from './strings';

type LiveSuggestion = Exclude<Suggestion, { kind: 'demo' }>;

export type ApplyInput = { s: LiveSuggestion; meId: string; statusEn: string };
export type Applied = { taskId: string; logId: string; prev: LiveSuggestion['prev']; viaEdit?: boolean };

function check(res: { error: { message: string } | null }) {
  if (res.error) throw new Error(res.error.message);
}

const INVALIDATE = ['tasks', 'task', 'activity', 'homeStats'];

function dateIn(lng: 'en' | 'ar', ms: number) {
  return fmtDate(ms, i18n.t(`${NS}.months`, { lng }), (m, d) => i18n.t(`${NS}.dateFmt`, { m, d, lng }));
}

export function useRoadmapApply() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ s, meId, statusEn }: ApplyInput): Promise<Applied> => {
      if (s.kind === 'move_due') {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data, error } = await (supabase as any).rpc('edit_task', { p_task: s.taskId, patch: { due_at: s.patch.due_at, base: { due_at: s.prev.due_at }, from: 'roadmap' } });
        if (error) throw new Error(error.message);
        const r = data as { result: string; log_id?: string };
        // someone changed the date meanwhile (R199): nothing saved, the card says it didn't go through
        if (r.result === 'moved_on') throw new Error('moved_on');
        return { taskId: s.taskId, logId: r.log_id ?? '', prev: s.prev, viaEdit: true };
      }
      check(await supabase.from('tasks').update(s.patch).eq('id', s.taskId));
      const key = 'setForecast';
      const res = await supabase
        .from('activity_log')
        .insert({
          actor_type: 'user',
          actor_id: meId,
          task_id: s.taskId,
          action: 'roadmap_adjusted',
          summary: i18n.t(`${NS}.log.${key}`, { task: s.task, date: dateIn('en', s.date), lng: 'en' }),
          summary_ar: i18n.t(`${NS}.log.${key}`, { task: s.task, date: dateIn('ar', s.date), lng: 'ar' }),
          reason: i18n.t(`${NS}.log.reason`, { status: statusEn, lng: 'en' }),
          undoable: true,
          undo_payload: { task_id: s.taskId, ...s.prev },
        })
        .select('id')
        .single();
      check(res);
      return { taskId: s.taskId, logId: res.data!.id, prev: s.prev };
    },
    onSettled: () => {
      for (const key of INVALIDATE) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}

export function useRoadmapUndo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ taskId, logId, prev, viaEdit }: Applied) => {
      if (viaEdit) {
        // the same date already (nothing was saved): nothing to undo
        if (!logId) return;
        check(await supabase.rpc('undo_task_changes' as never, { p_log: logId } as never));
        return;
      }
      check(await supabase.from('tasks').update(prev).eq('id', taskId));
      check(await supabase.from('activity_log').update({ undone_at: new Date().toISOString() }).eq('id', logId));
    },
    onSettled: () => {
      for (const key of INVALIDATE) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}
