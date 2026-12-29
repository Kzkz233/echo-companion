import { dailyTimeCodec, followAppTimezone } from '../../packages/contracts/daily-time.ts';
import { contributeAutomation, type AutomationField } from '../../packages/kernel/automation.ts';
import packageManifest from './echo-plugin.json' with { type: 'json' };
import { defineManifest } from '../../packages/kernel/registry.ts';
import { z } from 'zod';
import { id, invariant, SafeTaskFailure } from '../../packages/contracts/index.ts';
import { Clock } from '../../packages/kernel/clock.ts';
import { scheduleTimezone, nextDaily } from '../../packages/kernel/time.ts';
import { Store } from '../../packages/kernel/store.ts';
import { Events } from '../../packages/kernel/events.ts';
import type { Plugin, PluginContext } from '../../packages/kernel/registry.ts';
import { operations } from '../shared.ts';
import { decideOccurrence, latestSlot, setOccurrenceExecution, watchScheduleTimezone, dailyFields, missedFields, missedPolicy, recordOccurrence, validMinutes } from '../../packages/kernel/schedule-policy.ts';
export const jobSchema = z.object({
  id,
  name: z.string().min(1).max(160),
  provider: z.string(),
  input: z.unknown().default({}),
  enabled: z.boolean().default(false),
  mode: z.enum(['interval', 'daily']),
  minutes: z.number().int().min(1).max(525600).default(60),
  hour: z.number().int().min(0).max(23).default(7),
  minute: z.number().int().min(0).max(59).default(0),
  timezone: z.string().default(followAppTimezone),
  missedPolicy: missedPolicy.default('once'), validMinutes,
});
type Job = z.infer<typeof jobSchema> & { nextAt?: number; blocked?: string };
type Execution = {
  id: string;
  jobId: string;
  provider: string;
  slot: number;
  state: 'running' | 'succeeded' | 'failed' | 'unknown';
  futureReleased?: boolean;
  resolvedAt?: string;
  startedAt: string;
  finishedAt?: string;
  result?: unknown;
  error?: string;
};
function wasResolved(run?: Execution) {
  // Older checked-and-closed receipts predate the structured timestamp.
  return !!run?.resolvedAt || run?.error === '使用者已核对并结束；未重放。';
}
export class Scheduler {
  private ctx?: PluginContext;
  private running = new Set<string>();
  private disposers = new Map<string, () => void>();
  constructor(
    readonly store: Store,
    readonly events: Events,
    readonly clock: Clock,
  ) {
    store.db.exec("CREATE INDEX IF NOT EXISTS scheduler_runs_job_time ON documents(json_extract(data,'$.jobId'),json_extract(data,'$.startedAt')) WHERE namespace='scheduler-runs'");
    for (const e of store.documents<Execution>('scheduler-runs'))
      if (e.state === 'running') {
        store.put('scheduler-runs', e.id, { ...e, state: 'unknown', error: '进程中断，未重放。' });
        setOccurrenceExecution(store, e.provider === 'mail.sync' ? 'scheduler.mail' : 'scheduler.timed', e.jobId, e.slot, 'unknown');
      }
  }
  jobs() {
    return this.store.documents<Job>('scheduler-jobs');
  }
  private next(job: Job, now = Date.now()) {
    return job.mode === 'interval'
      ? now + job.minutes * 60000
      : nextDaily(new Date(now), job.hour, job.minute, scheduleTimezone(this.store, job.timezone));
  }
  save(value: unknown) {
    const job = jobSchema.parse(value);
    new Intl.DateTimeFormat('en', { timeZone: scheduleTimezone(this.store, job.timezone) });
    const old = this.store.document<Job>('scheduler-jobs', job.id);
    const sameSchedule = old && old.enabled === job.enabled && old.mode === job.mode &&
      old.minutes === job.minutes && old.hour === job.hour && old.minute === job.minute && old.timezone === job.timezone;
    const next = { ...job, nextAt: sameSchedule && old.nextAt ? old.nextAt : this.next(job), blocked: old?.blocked };
    this.store.put('scheduler-jobs', job.id, next);
    this.refresh();
    return next;
  }
  refresh() {
    for (const off of this.disposers.values()) off();
    this.disposers.clear();
    if (!this.ctx) return;
    const available = new Set(
      this.ctx.capabilities
        .list('scheduler.handlers@1')
        .filter((p) => p.state === 'active')
        .map((p) => p.id),
    );
    // A provider may declare that a later, distinct slot is independent.
    // Preserve the unresolved receipt, never replay its input.
    const independent=new Set(this.ctx.capabilities.list('scheduler.independent-slots@1')
      .filter(p=>p.state==='active').map(p=>p.id));
    for (const j of this.jobs()) {
      if(j.blocked && available.has(j.provider)&&independent.has(j.provider)){
        const previous=this.store.document<Execution>('scheduler-runs',j.blocked);
        if(previous?.state==='unknown'&&previous.provider===j.provider&&previous.jobId===j.id){
          this.store.transaction(()=>{
            this.store.put('scheduler-runs',previous.id,{...previous,futureReleased:true});
            j.blocked=undefined;
            j.nextAt=this.next(j);
            this.store.put('scheduler-jobs',j.id,j);
          });
        }
      }
      if (j.enabled && !j.blocked && available.has(j.provider) && !this.running.has(j.id)) {
        const nextAt = j.nextAt ?? this.next(j);
        this.store.put('scheduler-jobs', j.id, { ...j, nextAt });
        this.disposers.set(
          j.id,
          this.clock.at('scheduler.' + j.id, nextAt, () => this.due(j.id, nextAt)),
        );
      }
    }
  }
  private async due(id: string, first: number) {
    const job = this.store.document<Job>('scheduler-jobs', id);
    if (!job?.enabled || job.blocked || job.nextAt !== first || this.running.has(id)) return;
    const now = Date.now(), slot = latestSlot(first, now, job, scheduleTimezone(this.store, job.timezone));
    const decision = decideOccurrence(first, slot, now, job.missedPolicy ?? 'once', slot + (job.validMinutes ?? 60) * 60000);
    this.store.transaction(() => {
      recordOccurrence(this.store, job.provider === 'mail.sync' ? 'scheduler.mail' : 'scheduler.timed', id, undefined, decision);
      this.store.put('scheduler-jobs', id, { ...job, nextAt: job.mode === 'interval' ? slot + job.minutes * 60000 : this.next(job, now) });
    });
    try { if (decision.outcome !== 'skipped') await this.execute(id, slot, true); }
    finally { this.refresh(); this.events.emit('automation.changed', { owner: 'scheduler' }); }
  }
  async execute(jobId: string, slot = Date.now(), scheduled = false) {
    invariant(this.ctx, 'plugin_disabled', '调度插件未启用');
    const job = this.store.document<Job>('scheduler-jobs', jobId);
    invariant(job, 'job_missing', '任务不存在');
    const key = job.id + '.' + slot;
    const existing = this.store.document<Execution>('scheduler-runs', key);
    if (existing) return existing;
    invariant(!this.running.has(jobId), 'job_busy', '任务正在执行');
    invariant(!job.blocked, 'job_unknown', '请先核对未知执行');
    this.running.add(jobId);
    let execution: Execution = {
      id: key,
      jobId,
      provider: job.provider,
      slot,
      state: 'running',
      startedAt: new Date().toISOString(),
    };
    const type = job.provider === 'mail.sync' ? 'scheduler.mail' : 'scheduler.timed';
    if (scheduled) setOccurrenceExecution(this.store, type, jobId, slot, execution.state);
    this.store.put('scheduler-runs', key, execution);
    try {
      const result = await this.ctx.capabilities.invoke('scheduler.handlers@1', job.provider, {
        input: job.input,
        executionId: key,
        scheduledAt: new Date(slot).toISOString(),
      });
      execution = { ...execution, state: 'succeeded', result };
    } catch (e) {
      const knownFailure = e instanceof SafeTaskFailure;
      execution = {
        ...execution,
        state: knownFailure ? 'failed' : 'unknown',
        error: e instanceof Error ? e.message.slice(0, 500) : '没有取得确定回执',
      };
      if (!knownFailure)
        this.store.put('scheduler-jobs', jobId, {
          ...this.store.document<Job>('scheduler-jobs', jobId)!,
          blocked: key,
        });
    } finally {
      execution.finishedAt = new Date().toISOString();
      this.store.put('scheduler-runs', key, execution);
      if (scheduled) setOccurrenceExecution(this.store, type, jobId, slot, execution.state);
      const current = this.store.document<Job>('scheduler-jobs', jobId);
      if (current && current.nextAt === job.nextAt && (!scheduled || (current.nextAt ?? 0) <= Date.now()))
        this.store.put('scheduler-jobs', jobId, { ...current, nextAt: this.next(current) });
      this.running.delete(jobId);
      this.refresh();
      this.events.emit('scheduler.updated', { id: key, state: execution.state });
    }
    return execution;
  }
  private runOnce(id: string, requestId: string) {
            const key = 'scheduler.request.' + requestId;
            const found = this.store.get<{ jobId: string; slot: number } | undefined>(
              key,
              undefined,
            );
            invariant(
              !found || found.jobId === id,
              'idempotency_conflict',
              '同一请求编号不能执行不同任务',
            );
            const slot = found?.slot ?? Date.now();
            if (!found) this.store.set(key, { jobId: id, slot });
            return this.execute(id, slot);
  }
  plugin(): Plugin {
    return {
      manifest: defineManifest(packageManifest),
      references: (id) => this.jobs().filter((job) =>
        (job.input as { conversationId?: string } | undefined)?.conversationId === id)
        .map((job) => ({ label: job.name, page: 'automation', role: 'report',
          enabled: job.enabled, type: 'scheduler.timed', taskId: job.id })),
      activate: (ctx) => {
        this.ctx = ctx;
        ctx.capabilities.define({
          id:'scheduler.independent-slots@1',description:'后续周期独立，不重放未知结果',
          providePermission:'scheduler.contribute',consumePermission:'scheduler.execute',
          input:z.object({}),output:z.literal(true)
        });
        ctx.capabilities.define({
          id: 'scheduler.handlers@1',
          description: '业务插件可提供的任务处理器',
          input: z.object({
            input: z.unknown(),
            executionId: z.string(),
            scheduledAt: z.iso.datetime(),
          }),
          output: z.unknown(),
          providePermission: 'scheduler.contribute',
          consumePermission: 'scheduler.execute',
          cardinality: 'many',
        });
        const describe = (mail: boolean) => {
          const providers = ctx.capabilities.list('scheduler.handlers@1').filter((p) => p.state === 'active');
          const accounts = this.store.documents<{ id: string; name?: string; address?: string; username?: string }>('mail-accounts');
          if (mail && !providers.some(p => p.id === 'mail.sync') && !this.jobs().some(j => j.provider === 'mail.sync')) return;
          const fields: AutomationField[] = [
            ...(mail ? [{ key: 'accountId', label: '邮箱账户', kind: 'select' as const,
              options: accounts.map((a) => ({ value: a.id, label: a.name ?? a.address ?? a.username ?? a.id })) }]
              : [{ key: 'provider', label: '任务处理器', kind: 'select' as const,
                options: providers.filter((p) => p.id !== 'mail.sync').map((p) => ({ value: p.id, label: p.label })) },
                { key: 'input', label: '任务参数', kind: 'json' as const }]),
            { key: 'mode', label: '执行周期', kind: 'select', options: [{ value: 'interval', label: '按间隔' }, { value: 'daily', label: '每日' }] },
            { key: 'minutes', label: '间隔（分钟）', kind: 'number', min: 1, max: 525600, when: { key: 'mode', value: 'interval' } },
            ...dailyFields(),
            ...missedFields(),
          ];
          return {
            defaults: { mode: 'interval', minutes: 60, hour: 7, minute: 0, timezone: followAppTimezone, input: {}, missedPolicy: 'once', validMinutes: 60 },
            fields,
          };
        };
        const items = (mail: boolean) => {
          const providers = ctx.capabilities.list('scheduler.handlers@1').filter(p => p.state === 'active');
          const accounts = this.store.documents<{id:string; name?:string}>('mail-accounts');
          const jobs = this.jobs().filter(job => (job.provider === 'mail.sync') === mail);
          return jobs.map((job) => {
              const row = this.store.db.prepare("SELECT data FROM documents WHERE namespace='scheduler-runs' AND json_extract(data,'$.jobId')=? ORDER BY json_extract(data,'$.startedAt') DESC LIMIT 1").get(job.id) as {data:string} | undefined;
              const latest = row && JSON.parse(row.data) as Execution;
              const closed = wasResolved(latest);
              const accountId = (job.input as { accountId?: string } | undefined)?.accountId;
              const account=accounts.find(a=>a.id===accountId);
              const alias=account?.name?.trim();
              const generated=mail && /^Mail metadata:\s*/i.test(job.name);
              const detail=alias?.toLowerCase()==='gmail'?'Gmail':alias?.toLowerCase()==='qq'?'QQ':alias;
              const display=generated?{label:'邮件同步',detail}:
                job.provider.startsWith('backup.')&&job.name==='Private data backup'?{label:'自动备份'}:undefined;
              return {
                id: job.id, name: job.name, enabled: job.enabled, display,
                state: (this.running.has(job.id) ? 'running' : job.blocked ? 'failed' :
                  !job.enabled ? 'paused' : !providers.some((p) => p.id === job.provider) ? 'unavailable' :
                  'waiting') as import('../../packages/kernel/automation.ts').AutomationItem['state'],
                subject: display?undefined:mail?detail:providers.find(p=>p.id===job.provider)?.label,
                nextAt: job.enabled && !job.blocked ? job.nextAt : undefined,
                lastAt: latest?.finishedAt,
                needsReconciliation: Boolean(job.blocked),
                lastFailedExecutionAt: latest?.state==='failed'&&!closed?latest.finishedAt:undefined,
                settings: { ...job, missedPolicy: job.missedPolicy ?? 'once', validMinutes: job.validMinutes ?? 60, ...(mail ? { accountId } : {}) },
              };
            });
        };
        for (const mail of [true, false]) {
          const getJob = (id: string) => {
            const job = this.store.document<Job>('scheduler-jobs', id);
            invariant(job && (job.provider === 'mail.sync') === mail, 'job_missing', '未找到此类定时任务。');
            return job;
          };
          contributeAutomation(ctx, mail ? 'scheduler.mail' : 'scheduler.timed', mail ? '邮件同步' : '通用定时任务', {
            settingsCodec: dailyTimeCodec,
            describe: () => describe(mail), items: () => items(mail),
            save: (id, settings) => {
              if (this.store.document('scheduler-jobs', id)) getJob(id);
              const accountId = mail ? z.string().min(1).parse(settings.accountId) : undefined;
              invariant(!mail || this.store.document('mail-accounts', accountId!), 'mail_account_missing', '请选择有效邮箱账户。');
              invariant(mail || settings.provider !== 'mail.sync', 'job_provider', '请使用邮件同步任务类型。');
              return this.save({ ...settings, id, ...(mail ? { provider: 'mail.sync', input: { accountId } } : {}) });
            },
            remove: (id) => {
              const job = getJob(id);
              invariant(!this.running.has(id) && !job.blocked, 'job_busy', '请先结束执行或核对未知结果。');
              this.store.remove('scheduler-jobs', id);
              this.refresh();
              this.events.emit('scheduler.updated', { id });
            },
            run: (id, requestId) => {
              getJob(id);
              return this.runOnce(id, requestId);
            },
          });
        }
        const op = operations(ctx, 'scheduler');
        op('list', '任务和执行记录', z.object({ before: id.optional(), limit: z.number().int().min(1).max(500).default(500) }), 'scheduler.read', (v) => ({
          jobs: this.jobs(),
          runs: this.store.documentHistory<Execution>('scheduler-runs', 'startedAt', v.limit, v.before)
            .map(run=>({...run,reconciled:wasResolved(run)})),
          providers: ctx.capabilities.list('scheduler.handlers@1'),
        }));
        op(
          'save',
          '保存一个默认关闭的任务',
          jobSchema,
          'scheduler.write',
          (v) => this.save(v),
          false,
        );
        op(
          'run',
          '明确执行一次任务',
          z.object({ id, requestId: id }),
          'scheduler.write',
          (v) => {
            return this.runOnce(v.id, v.requestId);
          },
          false,
        );
        op(
          'resolve',
          '确认已核对未知执行，不重新执行',
          z.object({ id, confirmed: z.literal(true) }),
          'scheduler.write',
          (v) => {
            const e = this.store.document<Execution>('scheduler-runs', v.id);
            invariant(e?.state === 'unknown', 'execution_state', '仅未知执行可核对');
            this.store.put('scheduler-runs', v.id, {
              ...e,
              state: 'failed',
              resolvedAt: new Date().toISOString(),
              error: '使用者已核对并结束；未重放。',
            });
            setOccurrenceExecution(this.store, e.provider === 'mail.sync' ? 'scheduler.mail' : 'scheduler.timed', e.jobId, e.slot, 'failed');
            const j = this.store.document<Job>('scheduler-jobs', e.jobId);
            if (j && j.blocked===v.id)
              this.store.put('scheduler-jobs', j.id, {
                ...j,
                blocked: undefined,
                nextAt: this.next(j),
              });
            this.refresh();
            return { resolved: true };
          },
          false,
        );
        for (const e of this.store.documents<Execution>('scheduler-runs'))
          if (e.state === 'unknown'&&!e.futureReleased) {
            const j = this.store.document<Job>('scheduler-jobs', e.jobId);
            if (j) this.store.put('scheduler-jobs', j.id, { ...j, blocked: e.id });
          }
        ctx.dispose(watchScheduleTimezone(this.store, this.events, 'scheduler', () => {
          for (const job of this.jobs().filter(j => j.mode === 'daily' && j.timezone === followAppTimezone))
            this.store.put('scheduler-jobs', job.id, { ...job, nextAt: this.next(job) });
          this.refresh();
        }));
        ctx.capabilities.subscribe(() => this.refresh());
        queueMicrotask(() => this.refresh());
        ctx.dispose(() => {
          this.ctx = undefined;
          for (const off of this.disposers.values()) off();
          this.disposers.clear();
        });
      },
    };
  }
}
