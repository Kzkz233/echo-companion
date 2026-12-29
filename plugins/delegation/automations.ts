import { workerModelChoice } from '../../packages/contracts/task-model.ts';
import { dailyTimeCodec, followAppTimezone } from '../../packages/contracts/daily-time.ts';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { id, invariant } from '../../packages/contracts/index.ts';
import { executionRequest, plannedExecution } from '../../packages/contracts/work.ts';
import { conversationPermissions } from '../../packages/contracts/interaction.ts';
import { characterEnabled } from '../../packages/kernel/characters.ts';
import { Automation, contributeAutomation } from '../../packages/kernel/automation.ts';
import { scheduleTimezone, configuredTimezone, localTime, nextDaily } from '../../packages/kernel/time.ts';
import type { Caller, PluginContext } from '../../packages/kernel/registry.ts';
import type { Clock } from '../../packages/kernel/clock.ts';
import type { Router } from '../../packages/kernel/router.ts';
import type { Deliveries } from '../../packages/kernel/delivery.ts';
import type { DelegationPolicy } from './config.ts';
import { authorizeExecution } from './authorization.ts';
import { isDeepStrictEqual } from 'node:util';
import { selectedReasoning } from '../../packages/backends/model-metadata.ts';

import { missedPolicy, validMinutes, watchScheduleTimezone, dailyFields, missedFields, decideOccurrence, latestSlot, recordOccurrence } from '../../packages/kernel/schedule-policy.ts';

const type = 'delegation.automations';
const schema = z.object({
  id, name: z.string().trim().min(1).max(80), personaId: id,
  prompt: z.string().trim().min(1).max(50000), enabled: z.boolean().default(false),
  mode: z.enum(['once', 'daily', 'interval']).default('daily'),
  timezone: z.string().default(followAppTimezone),
  at: z.string().optional(), hour: z.number().int().min(0).max(23).default(7),
  minute: z.number().int().min(0).max(59).default(0),
  minutes: z.number().int().min(1).max(525600).default(60),
  missedPolicy: missedPolicy.default('valid'), validMinutes,
  execution: executionRequest.default({}),
  report: z.boolean().default(true), reportPrompt: z.string().max(10000).default('简要汇报任务的实际结果、需要确认的事项。'),
  outputTargets: z.array(z.string().min(1)).max(20).default(['core.chat']),
});
type Task = z.infer<typeof schema> & { nextAt?: number; lastAt?: string; lastError?: string; lastOutcome?: 'completed'|'failed'|'cancelled'|'unknown'|'skipped' };

/** General prompt automation is a stock task type using the same worker contract. */
export class AgentAutomations {
  private running = new Map<string, AbortController>();
  constructor(readonly router: Router, readonly clock: Clock,
    readonly policy: (personaId: string) => DelegationPolicy, readonly deliveries?: Deliveries) {}
  tasks() { return this.router.store.documents<Task>('agent-automations'); }
  private next(task: Task, now = Date.now()) {
    if (task.mode === 'once') {
      const local = task.at?.match(/^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)$/);
      return local ? localTime(local[1], Number(local[2]), Number(local[3]), configuredTimezone(this.router.store)) :
        task.at ? Date.parse(task.at) : NaN;
    }
    return task.mode === 'interval' ? now + task.minutes * 60000 :
      nextDaily(new Date(now), task.hour, task.minute, scheduleTimezone(this.router.store, task.timezone));
  }
  private parent(personaId: string) {
    const role = this.router.store.document<{ mainConversationId: string }>('characters', personaId);
    invariant(role, 'persona_missing', '请选择已有伙伴。');
    return role.mainConversationId;
  }
  private async authorize(task: Task) {
    const parent = this.parent(task.personaId);
    const execution = await authorizeExecution(this.router.store, task.personaId,
      this.router.store.binding(parent)?.profileId, this.policy(task.personaId), task.execution,
      id=>{const p=this.router.profile(id);return this.router.backend(p).capabilities?.(p).nativeSandbox===true});
    const profile = await this.router.inference.prepare(this.router.profile(execution.profileId), execution.reasoning);
    selectedReasoning(profile, execution.reasoning);
    invariant(this.router.inference.eligibility(this.router.inference.models().find(model => model.id === profile.id)!).worker,
      'worker_backend', '请选择支持工具执行的工作模型。');
    invariant(!execution.fullAccess || ['api', 'pi'].includes(profile.kind), 'worker_full_backend', '本机完全访问需要使用内置执行器。');
    return execution;
  }
  async save(raw: unknown, caller?: Caller) {
    const task = schema.parse(raw);
    new Intl.DateTimeFormat('en', { timeZone: scheduleTimezone(this.router.store, task.timezone) });
    invariant(!caller?.personaId || caller.personaId === task.personaId, 'task_owner', '只能管理当前伙伴的任务。');
    const old = this.router.store.document<Task>('agent-automations', task.id);
    invariant(!old || old.personaId === task.personaId, 'task_owner', '不能覆盖其他伙伴的任务。');
    if(caller?.kind==='agent'){
      const {terminal,fullAccess,toolPermissions,...plan}=task.execution;
      plannedExecution.parse(plan);
      invariant(!terminal && !fullAccess && toolPermissions===undefined ||
        terminal===old?.execution.terminal && fullAccess===old?.execution.fullAccess &&
        JSON.stringify(toolPermissions)===JSON.stringify(old?.execution.toolPermissions),
        'worker_scope','任务不能自行变更应用工具或终端权限。');
      task.execution={...plan,terminal:old?.execution.terminal,fullAccess:old?.execution.fullAccess,toolPermissions:old?.execution.toolPermissions};
    }
    // Character creation saves disabled task drafts before binding its main model.
    // Activation and every execution still validate the complete execution grant.
    if (task.enabled || this.router.store.binding(this.parent(task.personaId))) await this.authorize(task);
    const sameSchedule = old && old.enabled === task.enabled &&
      (['mode','at','hour','minute','minutes'] as const).every(key => old[key] === task[key]) && (old.timezone ?? followAppTimezone) === task.timezone;
    const nextAt = sameSchedule && old.nextAt ? old.nextAt : this.next(task);
    invariant(Number.isFinite(nextAt) && (task.mode !== 'once' || !task.enabled || sameSchedule || nextAt > Date.now()), 'task_time', '请填写未来的有效执行时间。');
    if (old && ((!task.enabled && old.enabled) || !isDeepStrictEqual(old.execution,task.execution) ||
        (old.report && (!task.report || !isDeepStrictEqual(old.outputTargets,task.outputTargets))))) {
      this.running.get(task.id)?.abort();
      this.router.workSessions.cancelOrigin(type, task.id);
    }
    const saved = { ...task, nextAt, lastAt:old?.lastAt, lastError:old?.lastError, lastOutcome:old?.lastOutcome };
    this.router.store.put('agent-automations', task.id, saved);
    this.schedule(saved);
    this.router.events.emit('automation.changed', { owner: 'delegation' });
    return saved;
  }
  private schedule(task: Task) {
    this.clock.cancel('agent-task.' + task.id);
    if (!task.enabled || !characterEnabled(this.router.store, task.personaId, 'delegation') || this.running.has(task.id)) return;
    const nextAt = task.nextAt ?? this.next(task);
    this.clock.at('agent-task.' + task.id, nextAt, () => this.due(task.id, nextAt));
  }
  private scheduledModel(task:Task) {
    const parent=this.router.store.document<{mainConversationId:string}>('characters',task.personaId);
    return workerModelChoice(task.execution.profileId,parent&&this.router.store.binding(parent.mainConversationId)?.profileId,
      this.policy(task.personaId)).profileId;
  }
  private async due(id: string, first: number) {
    const store = this.router.store, task = store.document<Task>('agent-automations', id);
    if (!task?.enabled || (task.nextAt !== undefined && task.nextAt !== first) ||
        !characterEnabled(store, task.personaId, 'delegation')) return;
    const now = Date.now(), slot = latestSlot(first, now, task, scheduleTimezone(store, task.timezone));
    const decision = decideOccurrence(first, slot, now, task.missedPolicy ?? 'valid', slot + (task.validMinutes ?? 60) * 60000);
    if(decision.outcome!=='skipped'){
      const blocked=await this.router.workerLaunches.needsSetup(this.scheduledModel(task));
      if(!isDeepStrictEqual(task,store.document<Task>('agent-automations',id)) || !characterEnabled(store,task.personaId,'delegation'))return;
      if(blocked){
        this.clock.at('agent-task.'+id,Date.now()+60000,()=>this.due(id,first));
        return;
      }
    }
    const requestId = 'auto-' + createHash('sha256').update(id + ':' + slot).digest('hex').slice(0, 40);
    const next = { ...task, enabled: task.mode !== 'once', nextAt: task.mode === 'interval'
      ? slot + task.minutes * 60000 : this.next(task, now) };
    store.transaction(() => {
      recordOccurrence(store, type, id, task.personaId, decision, '', requestId);
      // Claim this occurrence before dispatch. A crash cannot re-submit its tools.
      store.put('agent-automations', id, decision.outcome === 'skipped'
        ? {...next,lastAt:new Date(now).toISOString(),lastOutcome:'skipped',lastError:undefined} : next);
    });
    try {
      if (decision.outcome !== 'skipped') await this.run(id, requestId, true);
    } finally {
      const current = store.document<Task>('agent-automations', id);
      if (current) this.schedule(current);
      this.router.events.emit('automation.changed', { owner: 'delegation' });
    }
  }
  async run(id: string, requestId: string, scheduled = false) {
    const task = this.router.store.document<Task>('agent-automations', id);
    invariant(task, 'task_missing', '任务不存在。');
    invariant(characterEnabled(this.router.store, task.personaId, 'delegation'), 'character_disabled', '伙伴或任务功能已停用。');
    invariant(!this.running.has(id), 'task_busy', '任务正在执行。');
    const receiptKey = 'agent-task.' + requestId;
    const old = this.router.store.receipt(receiptKey);
    if (old) return old;
    const controller = new AbortController();
    this.running.set(id, controller);
    let error: string | undefined;
    let lastOutcome: Task['lastOutcome'] = 'failed';
    let delivery: Awaited<ReturnType<Deliveries['plan']>> | undefined;
    let started = false;
    try {
      const parent = this.parent(task.personaId);
      delivery = task.report ? await this.deliveries?.plan(parent, 'handoff', task.outputTargets,
        { task: { type, id: task.id } }, controller.signal) : undefined;
      const execution = await this.authorize(task);
      const work = this.router.workSessions.register({ id: 'agent-task-' + id,
        personaId: task.personaId, parentConversationId: parent, title: task.name,
        origin: { type, id: task.id, name: task.name, owner: 'delegation' },
        compaction: execution.compaction, maxOutputTokens: execution.maxOutputTokens,
        contextBlocks: execution.contextBlocks,
        permissions: conversationPermissions.parse({ echoTools: execution.toolPermissions,
          projectDirectory: execution.projectDirectory, readRoots: execution.workspaces.filter(root => !root.write).map(root => root.path),
          writeRoots: execution.workspaces.filter(root => root.write).map(root => root.path),
          codex: { sandbox: execution.write ? 'workspace-write' : 'read-only', approvals: execution.approvals },
          acp: { approvals: execution.approvals, terminal:execution.terminal, sandbox:execution.write?'workspace-write':'read-only' }, dsh: { approvals: execution.approvals }, pi: { tools: execution.approvals === 'ask' ? 'ask' : 'read',
            echoTools: execution.approvals === 'ask' ? 'ask' : 'read', projectWrite: execution.write,
            terminal: execution.terminal, fullAccess: execution.fullAccess } }),
      });
      this.router.store.saveReceipt(receiptKey, { state: 'running', taskId: id });
      started = true;
      const run = await this.router.workSessions.run({ id: work.id, profileId: execution.profileId,
        taskModel: this.router.modelReceipt(this.router.profile(execution.profileId), execution.modelSource ?? 'binding'),
        requestId, reasoning: execution.reasoning, timeoutMs: execution.timeoutMinutes * 60000,
        authority: { owner: 'delegation', taskType: type, taskId: id, permissions: execution.toolPermissions ?? [] },
        text: [execution.prompt, task.prompt,
          '这是自动化任务。本轮执行上述任务并核验结果，结束后说明实际成果和未完成事项。',
          task.report ? '用户渠道由主会话按任务设置汇报。' : '本次只保存结果，不主动向用户渠道发消息。'].filter(Boolean).join('\n\n'),
      }, controller.signal);
      const text = run.state === 'succeeded' ? run.result ?? '任务执行完成。' :
        run.state === 'unknown' ? '执行结果尚未确认。请先核对已有操作，不要重复执行。' :
        run.state === 'cancelled' ? '任务已取消。' : '任务未完成：' + task.name;
      lastOutcome = run.state === 'succeeded' ? 'completed' : run.state === 'unknown' ? 'unknown' : run.state === 'cancelled' ? 'cancelled' : 'failed';
      if (run.state !== 'succeeded') error = run.error ?? text;
      await this.router.taskResults.submit({ id: 'agent-result-' + requestId, conversationId: parent,
        source: 'handoff', task: task.name, text, report: task.report, executionError: error,
        context: { runKey: scheduled ? requestId : undefined, tasks:[{type,id}], workSessionId:work.id, executionState:run.state, executionRunId:run.id },
        reportPrompt: task.report ? task.reportPrompt : undefined, delivery }, controller.signal);
      const receipt = { state: run.state, taskId: id, runId: run.id };
      this.router.store.saveReceipt(receiptKey, receipt);
      return receipt;
    } catch (reason) {
      error = String(reason);
      if (lastOutcome !== 'unknown') lastOutcome = controller.signal.aborted ? 'cancelled' : 'failed';
      if (!controller.signal.aborted && !this.router.store.receipt('task-result.agent-result-' + requestId)) {
        // A failure before dispatch can still be explained on the configured route.
        // If the route itself could not be resolved, never choose a fallback destination.
        const report = task.report && !!delivery;
        await this.router.taskResults.submit({ id: 'agent-result-' + requestId,
          conversationId: this.parent(task.personaId), source: 'handoff', task: task.name,
          context: { runKey: scheduled ? requestId : undefined, tasks:[{type,id}], executionState:'failed' },
          text: (started ? '任务未完成：' : '任务未启动：') + task.name,
          executionError: error, report, delivery, reportPrompt: report ? task.reportPrompt : undefined,
        }, controller.signal).catch(() => {});
      }
      const receipt = { state: controller.signal.aborted ? 'cancelled' : 'failed', taskId: id, error };
      this.router.store.saveReceipt(receiptKey, receipt);
      return receipt;
    } finally {
      this.running.delete(id);
      const current = this.router.store.document<Task>('agent-automations', id);
      if (current) {
        const saved = { ...current, lastAt: new Date().toISOString(), lastOutcome, lastError: error,
          ...(!scheduled && task.mode === 'once' && current.nextAt === task.nextAt ? { enabled: false } : {}),
          nextAt: current.nextAt !== task.nextAt ? current.nextAt :
            scheduled && (current.mode === 'once' || (current.nextAt ?? 0) > Date.now()) ? current.nextAt : this.next(current) };
        this.router.store.put('agent-automations', id, saved);
        this.schedule(saved);
      }
      this.router.events.emit('automation.changed', { owner: 'delegation' });
    }
  }
  install(ctx: PluginContext) {
    contributeAutomation(ctx, type, '自定义任务', {
      settingsCodec: dailyTimeCodec,
      describe: () => ({ scope: 'character', goalField:'prompt', defaults: { prompt: '', execution: {}, report: true,
        reportPrompt: '简要汇报任务的实际结果、需要确认的事项。', outputTargets: ['core.chat'],
        mode: 'daily', hour: 7, minute: 0, timezone: followAppTimezone, minutes: 60, missedPolicy: 'valid', validMinutes: 60 },
        fields: [
          { key: 'personaId', label: '所属伙伴', kind: 'select', options: this.router.store.documents<any>('characters').map(role =>
            ({ value: role.id, label: this.router.store.document<any>('personas', role.id)?.name ?? role.id })) },
          { key: 'prompt', label: '任务要求', kind: 'textarea' },
          { key: 'mode', label: '执行周期', kind: 'select', allowEmpty:false, options: [
            { value: 'once', label: '执行一次' }, { value: 'daily', label: '每日' }, { value: 'interval', label: '按间隔' }] },
          { key: 'at', label: '执行时间', kind: 'datetime', description: '使用应用时区。', when: { key: 'mode', value: 'once' } },
          ...dailyFields(),
          { key: 'minutes', label: '间隔（分钟）', kind: 'number', min: 1, when: { key: 'mode', value: 'interval' } },
          ...missedFields(),
          { key: 'execution', label: '执行设置', kind: 'execution' },
          { key: 'report', label: '结果汇报', kind: 'boolean' },
          { key: 'reportPrompt', advanced: true, label: '汇报要求', kind: 'textarea', when: { key: 'report', value: true } },
          { key: 'outputTargets', label: '汇报渠道', kind: 'outputs', outputSource: 'handoff', when: { key: 'report', value: true } },
        ], }),
      items: () => this.tasks().map(task => ({ id: task.id, name: task.name, enabled: task.enabled,
          personaId: task.personaId, state: this.running.has(task.id) ? 'running' : !task.enabled ? 'paused' : task.lastError ? 'failed' : 'waiting',
          executionProfileId:this.scheduledModel(task),
          lastOutcome:task.lastOutcome ?? (task.lastError?'failed':undefined),
          lastSucceededAt:task.lastOutcome==='completed'?task.lastAt:undefined,
          nextAt: task.nextAt, lastAt: task.lastAt, settings: { ...task, missedPolicy: task.missedPolicy ?? 'valid', validMinutes: task.validMinutes ?? 60 } })),
      save: (id, value, actor) => this.save({ ...value, id },actor ? {...actor,kind:'agent',permissions:new Set(actor.permissions)}:undefined),
      remove: id => { invariant(!this.running.has(id), 'task_busy', '请先停止正在执行的任务。');
        this.clock.cancel('agent-task.' + id); this.router.store.remove('agent-automations', id); },
      run: (id, requestId) => this.run(id, requestId),
    });
    ctx.registry.register({ owner: 'delegation', name: 'delegation.schedule',
      description: '创建或编辑当前伙伴的自动化子任务：任务要求、执行时间、已授权执行配置和汇报渠道',
      permission: 'delegation.write', agentTool: true,
      input: z.object({ id:id.optional(), name:z.string().optional(), prompt:z.string().optional(),execution:plannedExecution.optional() }).catchall(z.unknown()), output: z.unknown(),
      run: async (value, caller, signal) => {
        invariant(caller.personaId && caller.conversationId, 'task_owner', '请从伙伴工作会话创建任务。');
        invariant(caller.conversationId === this.parent(caller.personaId), 'task_owner', '请由主会话创建自动化任务。');
        invariant(this.policy(caller.personaId).autonomous, 'delegation_policy', '伙伴未获准自主创建子任务。');
        const taskId = value.id ?? randomUUID();
        const exists = this.tasks().some(row => row.id === taskId);
        const result = await new Automation(ctx.capabilities).mutate(type, { action:'save', id:taskId, patch:true,
          settings:{ ...(!exists && {enabled:true}), ...value, personaId:caller.personaId },
          actor:{personaId:caller.personaId,conversationId:caller.conversationId,permissions:[...caller.permissions]} }, signal);
        return result.saved;
      } });
    ctx.registry.register({ owner: 'delegation', name: 'delegation.automations',
      description: '查看、启停、移除或立即执行当前伙伴的自定义任务', permission: 'delegation.write', agentTool: true,
      input: z.object({ action: z.enum(['list', 'pause', 'resume', 'run', 'remove']), id: id.optional(), requestId: id.optional() }),
      output: z.unknown(), run: async (value, caller, signal) => {
        invariant(caller.personaId && caller.conversationId === this.parent(caller.personaId), 'task_owner', '请从主会话管理任务。');
        if (value.action === 'list') return this.tasks().filter(task => task.personaId === caller.personaId);
        invariant(this.policy(caller.personaId).autonomous, 'delegation_policy', '伙伴未获准自主管理子任务。');
        const task = this.tasks().find(task => task.id === value.id && task.personaId === caller.personaId);
        invariant(task, 'task_missing', '任务不存在。');
        if (value.action === 'run') return this.run(task.id, value.requestId ?? randomUUID());
        if (value.action === 'remove') {
          this.running.get(task.id)?.abort(); this.clock.cancel('agent-task.' + task.id);
          this.router.store.remove('agent-automations', task.id); return { removed: true };
        }
        const result = await new Automation(ctx.capabilities).mutate(type,{action:'save',id:task.id,
          patch:true,requireExisting:true,settings:{enabled:value.action === 'resume'},
          actor:{personaId:caller.personaId,conversationId:caller.conversationId!,permissions:[...caller.permissions]}},signal);
        return result.saved;
      } });
    ctx.dispose(watchScheduleTimezone(this.router.store, this.router.events, 'delegation', () => {
      for (const task of this.tasks()) {
        const follows = !task.timezone || task.timezone === followAppTimezone;
        const localOnce = task.mode === 'once' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(task.at ?? '');
        if (!task.enabled || !(localOnce || follows && task.mode === 'daily')) continue;
        const saved = { ...task, nextAt: this.next(task) };
        this.router.store.put('agent-automations', task.id, saved);
        this.schedule(saved);
      }
    }));
    for (const task of this.tasks()) this.schedule(task);
    ctx.dispose(this.router.events.subscribe(event => {
      if (['character.activity.changed', 'characters.updated'].includes(event.type)) {
        for (const task of this.tasks()) if (event.data.personaId === task.personaId) {
          // A running request was authorized against the previous role configuration.
          if (event.type === 'characters.updated' ? event.data.authorityChanged !== false : !event.data.enabled) {
            this.running.get(task.id)?.abort();
            this.router.workSessions.cancelOrigin(type, task.id);
          }
            if (event.type === 'character.activity.changed' && event.data.enabled && task.enabled &&
                task.nextAt !== undefined && task.nextAt <= Date.now()) {
              const saved = { ...task, enabled: task.mode !== 'once', nextAt: this.next(task) };
              this.router.store.put('agent-automations', task.id, saved);
              this.schedule(saved);
              continue;
            }
          this.schedule(task);
        }
      }
    }));
    ctx.dispose(() => { for (const task of this.tasks()) this.clock.cancel('agent-task.' + task.id);
      for (const controller of this.running.values()) controller.abort(); });
  }
}
