import { invariant, type Message, type Run } from '../contracts/index.ts';
import type { DeliveryPlan } from '../contracts/delivery.ts';
import type { Router } from './router.ts';
import { captureMessageContext } from './message-context.ts';
import { explainFailure } from './task-failure.ts';
import { configuredTimezone } from './time.ts';

import {handoffEvidence,type ExecutionRef} from './execution-evidence.ts';
export type TaskResultInput = {
  id: string; conversationId: string; text: string; source: Message['source'];
  task: string; report: boolean; delivery?: DeliveryPlan; reportPrompt?: string;
  reasoning?: import('../contracts/index.ts').Reasoning; expiresAt?: number;
  bubble?: boolean; localOnly?: boolean; triggerKind?: string;
  // Private diagnostics stay on the receipt; only a bounded category and action enter context.
  executionError?: string;
  context?: ExecutionRef & {
    runKey?: string; resumable?: boolean; tasks?: (ExecutionRef & { type: string; id: string })[];
    outputId?: string; evidenceIds?: string[]; reviewable?: boolean;
  };
};
/** One durable, model-visible result; waking the role is a separate decision. */
export class TaskResults {
  constructor(readonly router: Router) {}
  /** A continuation is bound to a single result of the active parent turn.
   * A tool may defer a report only after claiming that exact result. */
  checkContinuation(run: Run, type: string, id: string, attempt: number) {
    const { store } = this.router;
    const record = store.receipt('task-result.' + run.requestId);
    const tasks = record?.context?.tasks;
    const ref = tasks?.length === 1 ? tasks[0] : undefined;
    invariant(run.source === 'handoff' && store.run(run.id)?.state === 'running' &&
      record?.conversationId === run.conversationId && record.report === true && !record.continuation &&
      ref?.canRevise === true && ref.type === type && ref.id === id && ref.attempt === attempt &&
      !store.assistantForRun(run.id) && !store.channelFinalsForRun(run).length,
      'handoff_scope', '只能在汇报前安排当前结果的一次返工。');
    return record;
  }

  defer(run: Run, type: string, id: string, attempt: number) {
    const record = this.checkContinuation(run, type, id, attempt);
    this.router.store.saveReceipt('task-result.' + run.requestId, {
      ...record, continuation: { runId: run.id, type, id, attempt },
    });
  }

  deferred(run: Run) {
    return run.source === 'handoff' &&
      this.router.store.receipt('task-result.' + run.requestId)?.continuation?.runId === run.id;
  }

  async submit(input: TaskResultInput, signal = new AbortController().signal): Promise<
    { state: 'recorded' | 'queued' } | { state: 'executed'; run: Run }
  > {
    signal.throwIfAborted();
    const { store } = this.router;
    const conversation = store.conversation(input.conversationId);
    invariant(conversation, 'missing_conversation', '结果所属会话不存在。');
    const key = 'task-result.' + input.id;
    const messageContext = await captureMessageContext(this.router.capabilities, {
      role: 'system', source: input.source, time: new Date().toISOString(),
      timezone: configuredTimezone(store), origin: { sender: 'system', task: input.task },
    }, signal);
    // Capture may await a plugin. Claim the result only after it completes, so concurrent retries share one row.
    const old = store.receipt(key);
    invariant(!old || old.text === input.text && old.conversationId === input.conversationId &&
      old.report === input.report, 'result_conflict', '同一任务结果的内容或处理方式已改变。');
    const failed = input.context?.executionState === 'failed';
    const problem = failed && input.executionError ? explainFailure(input.executionError) : undefined;
    const hasFailure = failed || input.context?.tasks?.some(row => row.executionState === 'failed');
    const evidence=old?.evidence??(old?[]:handoffEvidence(store,input.conversationId,input.context));
    const text = (old?.composedText as string | undefined) ?? [
      input.report ? input.reportPrompt : '这是任务结果记录，无需主动回复或继续执行；后续对话涉及此事时可参考。',
      input.report && hasFailure && '先判断原目标是否已达成，已有替代成果就只汇报有效结果。未完成时说明实际影响和可行的下一步，不照抄报错，不把执行失败说成等待授权。不得重放已执行或结果不明的操作。',
      input.text,
      input.report && evidence.length>0 && 'Echo 核验摘要（task 为本批顺序，从 1 开始）：'+JSON.stringify(evidence),
      input.report && evidence.length>0 && 'receipts 为 Echo 后端已确认的调用，steps 仅为工作端报告的步骤状态。按原目标比对交付物与回执；回执已证明的事实无需再索取原始日志或退出码。成功调用不等于目标达成，证据冲突或未确认时说明缺口，不自动重放。',
      problem && [problem.reason, problem.next].join('。'),
      failed && input.context?.resumable && '已保存断点，可在任务详情中继续。',
    ].filter(Boolean).join('\n\n');
    let messageId = old?.messageId as string | undefined;
    if (!messageId) store.transaction(() => {
      messageId = store.append(input.conversationId, 'system', input.source, text, undefined, {
        taskResultId: input.id, report: input.report,
        taskResult: { id: input.id, task: input.task, text: input.text, ...input.context },
        messageContext,
      }).id;
      store.saveReceipt(key, { text: input.text, conversationId: input.conversationId,
        context: input.context, evidence, executionError: failed ? input.executionError?.slice(0,4000) : undefined,
        report: input.report, messageId, composedText: text,
        request: { delivery: input.delivery, reasoning: input.reasoning, expiresAt: input.expiresAt,
          bubble: input.bubble, localOnly: input.localOnly, triggerKind: input.triggerKind,
          messageOrigin: { sender: 'system', task: input.task } } });
    });
    this.router.events.emit('message.posted', { conversationId: input.conversationId });
    if (!input.report) return { state: 'recorded' };
    const request = { conversationId: input.conversationId, requestId: input.id, text,
      source: input.source, delivery: input.delivery, reasoning: input.reasoning,
      recordedInputId: messageId, expiresAt: input.expiresAt,
      bubble: input.bubble, localOnly: input.localOnly, triggerKind: input.triggerKind,
      messageOrigin: { sender: 'system', task: input.task },
      ...(old?.request as object ?? {}) };
    const previous = store.run(input.id);
    if (previous) return { state: 'executed', run: previous };
    if (this.router.isBusy(input.conversationId) || store.unresolved(input.conversationId).length ||
        store.queuedInput(input.conversationId)) {
      this.router.enqueue(request);
      return { state: 'queued' };
    }
    return { state: 'executed', run: await this.router.send(request, signal) };
  }
}
