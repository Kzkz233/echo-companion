import type { TaskModelReceipt } from '../contracts/task-model.ts';
import { describeFailure } from './task-failure.ts';
import type { Deliveries } from './delivery.ts';
import type { Store } from './store.ts';
import type { OutputEnvelope } from '../contracts/delivery.ts';

// Read the execution ledger even when the worker failed before producing a handoff.
const workOrigin = `FROM documents w JOIN conversations c ON c.id=json_extract(w.data,'$.conversationId')
  AND json_extract(c.data,'$.personaId')=json_extract(w.data,'$.personaId')`;
export function latestFailedTaskExecutions(store: Store, type?: string) {
  const rows = store.db.prepare(`SELECT json_extract(w.data,'$.origin.type') AS type,
    json_extract(w.data,'$.origin.id') AS id, json_extract(w.data,'$.personaId') AS personaId,
    json_extract(r.data,'$.createdAt') AS at, json_extract(r.data,'$.state') AS state
    ${workOrigin} JOIN runs r ON r.rowid=(SELECT recent.rowid FROM runs recent
      WHERE recent.conversation_id=c.id AND json_extract(recent.data,'$.state') IN ('failed','succeeded','cancelled','unknown')
      ORDER BY recent.rowid DESC LIMIT 1)
    WHERE w.namespace='work-sessions' AND (? IS NULL OR json_extract(w.data,'$.origin.type')=?)
    ORDER BY at, r.rowid`).all(type ?? null, type ?? null);
  const failed = new Map<string, string>();
  for (const row of rows) {
    const key = JSON.stringify([row.type, row.id, row.personaId]);
    if (row.state === 'failed') failed.set(key, String(row.at));
    else failed.delete(key);
  }
  return failed;
}

export function taskExecutionFailures(store: Store, type: string, id: string, personaId?: string) {
  const rows = store.db.prepare(`SELECT r.id, json_extract(r.data,'$.createdAt') AS at,
    json_extract(r.data,'$.profileId') AS profile, json_extract(r.data,'$.meta.taskModel') AS model,
    json_extract(r.data,'$.error') AS error
    ${workOrigin} JOIN runs r ON r.conversation_id=c.id
    WHERE w.namespace='work-sessions' AND json_extract(w.data,'$.origin.type')=$type
      AND json_extract(w.data,'$.origin.id')=$id AND ($persona IS NULL OR json_extract(w.data,'$.personaId')=$persona)
      AND json_extract(r.data,'$.state')='failed'
    ORDER BY r.rowid DESC LIMIT 20`).all({ type, id, persona: personaId ?? null }) as
    { id: string; at: string; profile: string; error: string | null; model: string | null }[];
  return rows.map(row => ({ id: row.id, at: row.at, failure: describeFailure(store, row.error || '执行失败',
    'execution', row.profile, row.model ? JSON.parse(row.model) as TaskModelReceipt : undefined) }));
}

// Match durable identities only. Older plugins stored the task reference in the
// delivery plan or in the originating work session, before explicit result refs.
export function taskHistory(
  store: Store,
  deliveries: Deliveries,
  type: string,
  id: string,
  personaId?: string,
) {
  const rows = store.db
    .prepare(
      `
    SELECT m.data FROM messages m
    JOIN conversations c ON c.id=m.conversation_id
    JOIN receipts r ON r.id='task-result.'||json_extract(m.data,'$.meta.taskResultId')
    LEFT JOIN documents w ON w.namespace='work-sessions' AND w.id=json_extract(r.data,'$.context.workSessionId')
    WHERE json_extract(m.data,'$.meta.taskResultId') IS NOT NULL AND m.id=json_extract(r.data,'$.messageId')
      AND ($persona IS NULL OR json_extract(c.data,'$.personaId')=$persona)
      AND (EXISTS (SELECT 1 FROM json_each(r.data,'$.context.tasks') t WHERE json_extract(t.value,'$.type')=$type AND json_extract(t.value,'$.id')=$id)
        OR (json_extract(r.data,'$.context.tasks') IS NULL AND (
          (json_extract(r.data,'$.request.delivery.task.type')=$type AND json_extract(r.data,'$.request.delivery.task.id')=$id)
          OR (json_extract(w.data,'$.origin.type')=$type AND json_extract(w.data,'$.origin.id')=$id)
          OR ($type='delegation' AND json_extract(m.data,'$.meta.taskResultId') IN
            (SELECT json_extract(d.data,'$.requestId') FROM receipts d WHERE d.id GLOB $prefix
             AND substr(d.id,length($base)+1) NOT GLOB '*[^0-9]*')))))
    ORDER BY m.rowid DESC LIMIT 20
  `,
    )
    .all({
      persona: personaId ?? null,
      type,
      id,
      base: 'delegation-return-' + id + '.',
      prefix: 'delegation-return-' + id + '.[0-9]*',
    }) as { data: string }[];
  return rows.map((row) => {
    const message = JSON.parse(row.data);
    const resultId = message.meta.taskResultId;
    const receipt = store.receipt('task-result.' + resultId)!;
    const run = receipt.report ? store.run(resultId) : undefined;
    const parent = run?.conversationId === message.conversationId ? run : undefined;
    const queue = store.receipt('input-' + resultId);
    const messageOutputs = parent
      ? (
          store.db
            .prepare(
              "SELECT id, json_extract(data,'$.meta.replyPhase') AS phase FROM messages WHERE conversation_id=? AND json_extract(data,'$.runId')=?",
            )
            .all(message.conversationId, parent.id) as { id: string; phase: string | null }[]
        ).map(m => ({key:'message.' + m.id, phase:m.phase}))
      : [];
    if (receipt.context?.outputId) messageOutputs.push({key: receipt.context.outputId, phase: null});
    const outputs = messageOutputs.flatMap(({key, phase}) => {
      const out = store.document<OutputEnvelope>('outputs', key);
      return out && out.conversationId === message.conversationId
        ? [{ ...out, phase, deliveries: deliveries.rows(key) }]
        : [];
    });
    // A single handoff can contain different outcomes for different tasks.
    const ref = receipt.context?.tasks?.find((t: {type:string; id:string}) => t.type === type && t.id === id);
    const execution = ref?.executionState ? ref : receipt.context;
    const child = execution?.executionRunId ? store.run(execution.executionRunId) : undefined;
    const work = child && execution?.workSessionId && store.document<{conversationId:string; parentConversationId:string}>('work-sessions', execution.workSessionId);
    const childProfile = work?.conversationId === child?.conversationId && work?.parentConversationId === message.conversationId ? child?.profileId : undefined;
    const handoffError = parent?.error ?? queue?.error;
    return {
      evidence: childProfile?receipt.evidence?.find((p:{task:number})=>p.task===(receipt.context?.tasks?.indexOf(ref)??0)+1):undefined,
      executionRunId: childProfile ? child?.id : undefined,
      executionModel: childProfile ? child?.meta.taskModel : undefined,
      handoffModel: parent?.meta.taskModel,
      executionFailure: execution?.executionState === 'failed'
        ? describeFailure(store, (childProfile && child?.error) || receipt.executionError ||
            (ref?.executionState ? '任务执行失败' : receipt.text), 'execution', childProfile, childProfile ? child?.meta.taskModel as TaskModelReceipt : undefined) : undefined,
      handoffFailure: handoffError ? describeFailure(store, handoffError, 'handoff', parent?.profileId, parent?.meta.taskModel as TaskModelReceipt | undefined) : undefined,
      id: resultId,
      personaId: store.conversation(message.conversationId)?.personaId,
      runKey: receipt.context?.runKey as string | undefined,
      resumable: receipt.context?.resumable === true,
      expectedTargets: receipt.report && !receipt.continuation ? ((parent?.meta.delivery as OutputEnvelope['plan'] | undefined)?.targets ?? receipt.request?.delivery?.targets ?? []).map((t: {id:string; label:string; ready?:boolean; issue?:string}) =>
        ({ id:t.id, label:t.label, ready:t.ready, issue: t.ready === false ? t.issue : undefined })) : [],
      createdAt: message.createdAt,
      text: receipt.text,
      executionState: execution?.executionState,
      handoff: receipt.continuation ? 'revising' : receipt.report
        ? (parent?.state ??
          (queue?.input?.conversationId === message.conversationId ? queue?.state : undefined) ??
          'unconfirmed')
        : 'recorded',
      error: parent?.error ?? queue?.error,
      outputs,
    };
  });
}

// The archive belongs to the role. Its entries outlive the plugin registration.
export function recordedTasks(store:Store, personaId:string) {
  return store.db.prepare(`
    SELECT json_extract(t.value,'$.type') AS type,json_extract(t.value,'$.id') AS id,
           json_extract(m.data,'$.meta.taskResult.task') AS label,json_extract(m.data,'$.createdAt') AS lastAt,
           max(m.rowid) AS latest
    FROM conversations c JOIN messages m ON m.conversation_id=c.id
    JOIN receipts r ON r.id='task-result.'||json_extract(m.data,'$.meta.taskResultId')
    JOIN json_each(coalesce(json_extract(r.data,'$.context.tasks'),
                            json_array(json_extract(r.data,'$.request.delivery.task')))) t
    WHERE json_extract(c.data,'$.personaId')=? AND json_extract(m.data,'$.meta.taskResultId') IS NOT NULL
      AND json_extract(r.data,'$.messageId')=m.id AND json_extract(t.value,'$.id') IS NOT NULL
      AND json_extract(t.value,'$.type')!='delegation'
    GROUP BY json_extract(t.value,'$.type'),json_extract(t.value,'$.id') ORDER BY latest DESC
  `).all(personaId).map(({latest,...row})=>row);
}
