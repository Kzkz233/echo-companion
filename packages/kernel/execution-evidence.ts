import type { Store } from './store.ts';
import type { WorkSession } from './work-sessions.ts';
import type { ExecutionItem } from '../contracts/execution.ts';

export type OperationProof = {
  name: string;
  count: number;
  at: string;
  build?: { desktop: string; backend: string; revision: string; consistent: boolean };
};
export type Proof = {
  steps: { completed: number; failed: number; cancelled: number; unconfirmed: number };
  receipts: OperationProof[];
  omitted: number;
};
export type ExecutionRef = {
  executionState?: string;
  executionRunId?: string;
  workSessionId?: string;
  attempt?: number;
  canRevise?: boolean;
};

// Only the execution ledger can make this projection. Never serialize raw
// item titles, arguments, tool output, paths or backend-controlled free text.
export function summarize(
  items: Iterable<ExecutionItem>,
  receipts: OperationProof[],
  omitted: number,
): Proof | undefined {
  const steps = { completed: 0, failed: 0, cancelled: 0, unconfirmed: 0 };
  let observed = false;
  for (const item of items) {
    if (!['tool', 'command', 'files'].includes(item.kind)) continue;
    observed = true;
    const key =
      item.state === 'completed' || item.state === 'failed' || item.state === 'cancelled'
        ? item.state
        : 'unconfirmed';
    steps[key]++;
  }
  return observed || receipts.length ? { steps, receipts, omitted } : undefined;
}
export function evidenceFor(
  store: Store,
  parent: string,
  ref: ExecutionRef,
  task?: { type: string; id: string },
) {
  if (!ref.workSessionId || !ref.executionRunId) return;
  const work = store.document<WorkSession>('work-sessions', ref.workSessionId);
  const run = store.run(ref.executionRunId);
  if (
    !work ||
    !run ||
    run.id !== ref.executionRunId ||
    run.state === 'running' ||
    work.conversationId !== run.conversationId ||
    work.parentConversationId !== parent ||
    work.personaId !== store.conversation(parent)?.personaId ||
    (task && (task.type !== work.origin.type || task.id !== work.origin.id))
  )
    return;
  return store.document<Proof>('execution-receipts', run.id);
}

export function handoffEvidence(
  store: Store,
  parent: string,
  context?: ExecutionRef & { tasks?: (ExecutionRef & { type: string; id: string })[] },
) {
  if (!context) return [];
  const rows = context.tasks ?? [];
  const selected = rows.length ? rows.slice(0, 8) : [undefined];
  return selected.flatMap((task, i) => {
    const ref = task?.executionRunId ? task : rows.length <= 1 ? context : undefined;
    const proof = ref && evidenceFor(store, parent, ref, task);
    if (!proof) return [];
    const visible = proof.receipts.slice(0, rows.length > 1 ? 1 : 4);
    return [
      {
        task: i + 1,
        attempt: ref?.attempt,
        ...proof,
        receipts: visible,
        omitted: proof.omitted + proof.receipts.slice(visible.length).reduce((n, r) => n + r.count, 0),
      },
    ];
  });
}
