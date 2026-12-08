// «اللي خلص، يختفي» (backlog 3.00c, owner 2 Dec 2026, testers first: features.finished_leaves). Once a save really
// went through, the thing it answered leaves every list at once (the count drops with it); the server's next answer
// decides after that. Nothing here runs before the save, so a failed save leaves everything where it was.
import type { QueryClient } from '@tanstack/react-query';

type ById = { id?: string | null };
type NeedItem = { kind: string; task_id: string | null; decision_id: string | null };

/** a decision just answered: off «يحتاجك», the Decisions cards and the shared count */
export function dropDecision(qc: QueryClient, id: string) {
  qc.setQueriesData<ById[]>({ queryKey: ['decisions'] }, (old) => (Array.isArray(old) ? old.filter((d) => d?.id !== id) : old));
  qc.setQueriesData<NeedItem[]>({ queryKey: ['needsYouItems'] }, (old) => (Array.isArray(old) ? old.filter((i) => i.decision_id !== id) : old));
}

/** another «يحتاجك» row just settled (work approved, a question opened, a cancel answered…): off the shared list */
export function dropNeed(qc: QueryClient, kind: string, taskId: string | null, alertIds: string[] = []) {
  qc.setQueriesData<NeedItem[]>({ queryKey: ['needsYouItems'] }, (old) =>
    Array.isArray(old) ? old.filter((i) => !(i.kind === kind && i.task_id === taskId && !i.decision_id)) : old,
  );
  if (alertIds.length)
    qc.setQueriesData<ById[]>({ queryKey: ['needsYouAsks'] }, (old) => (Array.isArray(old) ? old.filter((a) => !alertIds.includes(a?.id ?? '')) : old));
}
