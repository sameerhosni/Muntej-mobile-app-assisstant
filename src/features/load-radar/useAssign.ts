// Write for screen 11: move a task to a new owner through edit_task (owner, 7 Dec 2026: one path for every edit — the
// hand-over checks, the plan goes to the new owner, «عطاك» / «نقل» lines, activity_log with undo). The Load Radar reason
// (how loaded the new owner is) is added to that log row.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import i18n from '@/lib/i18n';
import { supabase } from '@/lib/supabase';
import { NS } from './strings';

export type AssignInput = {
  taskId: string;
  taskTitle: string;
  meId: string;
  prevOwnerId: string | null;
  to: { id: string; name: string; nameAr: string };
  totalPct: number;
};

function check(res: { error: { message: string } | null }) {
  if (res.error) throw new Error(res.error.message);
}

const first = (n: string) => n.trim().split(/\s+/)[0] ?? n;

export function useAssign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ taskId, prevOwnerId, to, totalPct }: AssignInput) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).rpc('edit_task', { p_task: taskId, patch: { owner_id: to.id, base: { owner_id: prevOwnerId }, from: 'load_radar' } });
      if (error) throw new Error(error.message);
      const r = data as { result: string; log_id?: string };
      // someone moved it meanwhile (R199): nothing saved
      if (r.result === 'moved_on') throw new Error('moved_on');
      if (r.log_id) {
        const en = (k: string, o: Record<string, string>) => i18n.t(`${NS}.log.${k}`, { ...o, lng: 'en' });
        // why Load Radar picked them (the log row is the editor's own: activity_update allows it)
        await supabase.from('activity_log').update({ reason: en('reason', { name: first(to.name), pct: String(totalPct) }) }).eq('id', r.log_id);
      }
    },
    onSettled: () => {
      for (const key of ['tasks', 'task', 'activity', 'homeStats']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}
