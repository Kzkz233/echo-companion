import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import {
  Harness,
  createRegistry,
  defineExtension,
  defineSignal,
  defineTask,
  type TaskId,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { invariant } from '../contracts/index.ts';

/** Only stable references cross the scheduling boundary. The owner reloads
 * current permissions and claims the attempt in its own execution ledger. */
type Dispatch = { id: string; attempt: number };
type Job = { ticket: Promise<TaskId<null>>; done: Promise<void> };
// The owner decides what is a prerequisite or a resource conflict. Only
// Durable owns the wait, checkpoint and cancellation of the blocked attempt.
type Dependencies = { after: string[]; policy: 'allSettled' | 'any' };
type Handler = (request: Dispatch, signal: AbortSignal) => Promise<void | Dependencies>;
const name = 'echo.dispatch';
const settledSignal = defineSignal({
  name: 'echo.recheck',
  version: 1,
  schema: { type: 'boolean' },
});

export class DurableDispatch {
  private readonly jobs = new Map<string, Job>();
  private closing = false;
  private revision = 0;
  private readonly recovered = new Map<string, { ref: Dispatch; id: TaskId<null> }>();
  private constructor(
    private readonly engine: Harness,
    private readonly add: (ref: Dispatch) => Promise<TaskId<null>>,
    private readonly onSettled: (ref: Dispatch, error?: unknown) => void,
  ) {}

  static async open(
    path: string,
    owner: string,
    perform: Handler,
    settled: (ref: Dispatch, error?: unknown) => void,
  ) {
    invariant(/^[a-z][a-z_]*$/.test(owner), 'work_owner', '无效的任务归属。');
    const registry = createRegistry();
    let queue: DurableDispatch;
    const task = defineTask<Dispatch, { phase: 'dispatch'; key?: string }, null>({
      name,
      version: 1,
      initial: () => ({ phase: 'dispatch' }),
      phases: {
        dispatch: async (job, rt, c) => {
          const revision = queue.revision;
          const pending = await perform(job.input, rt.signal);
          if (pending) {
            const tickets = pending.after.flatMap((id) => {
              const other = queue.jobs.get(id);
              return other && id !== job.input.id ? [other.ticket] : [];
            });
            // A completed prerequisite may leave the live graph between admission
            // and commit. Re-read business state before taking any external action.
            const on = await Promise.all(tickets);
            if (on.length) {
              await rt.commit(
                () => ({
                  status: 'waiting',
                  checkpoint: { phase: 'dispatch' },
                  on,
                  policy: pending.policy,
                }),
                c,
              );
              return;
            }
            // Only externally unresolved effects remain. Await host reconciliation
            // instead of repeatedly relaunching a worker with an uncertain outcome.
            const key = crypto.randomUUID();
            await rt.commit(
              () => ({
                status: 'sleeping',
                checkpoint: { phase: 'dispatch', key },
                signals: [settledSignal.key(key)],
              }),
              c,
            );
            if (revision !== queue.revision)
              await queue.engine.signal(job.id, settledSignal, key, true, c);
            return;
          }
          await rt.commit(
            () => ({ status: 'terminal', outcome: { status: 'completed', result: null } }),
            c,
          );
        },
      },
      abort: (_job, rt, c) =>
        rt.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), c),
    });
    registry.install(defineExtension({ name: 'echo.work', tasks: [task] }));
    const db = await openNodeSqliteStorage(path, { prefix: 'pijobs_' + owner + '_' });
    const engine = await Harness.open(db, { registry, models: createModels() }, ctx);
    try {
      const root = await engine.root(ctx);
      queue = new DurableDispatch(
        engine,
        (ref) =>
          root.commit(
            (tx) =>
              tx.createTask(task, ref, { ownership: { kind: 'conversation' }, background: true }),
            ctx,
          ),
        settled,
      );
      const { tasks } = await engine.inspect(ctx);
      for (const { record } of tasks) {
        if (record.kind !== name) continue;
        const ref = record.input as Dispatch;
        queue.recovered.set(ref.id, { ref, id: record.id as TaskId<null> });
      }
      return queue;
    } catch (error) {
      await engine.close(ctx);
      throw error;
    }
  }

  start() {
    if (this.closing) return;
    // waitForTask itself enables scheduling. Do not arm it while the caller
    // is still reconciling previous runs or registering its operations.
    for (const { ref, id } of this.recovered.values()) this.track(ref, Promise.resolve(id));
    this.recovered.clear();
    this.engine.resume();
    void this.wakeBlocked().catch(() => {});
  }
  has(id: string) {
    return this.jobs.has(id) || this.recovered.has(id);
  }
  dispatch(ref: Dispatch) {
    invariant(!this.closing && !this.has(ref.id), 'task_busy', '任务仍在运行。');
    this.track(ref, this.add(ref));
  }
  private track(ref: Dispatch, ticket: Promise<TaskId<null>>) {
    const finish = (error?: unknown) => {
      if (this.jobs.get(ref.id)?.ticket === ticket) this.jobs.delete(ref.id);
      if (this.closing) return;
      this.revision++;
      this.onSettled(ref, error);
    };
    const done = ticket
      .then((id) => this.engine.waitForTask(id, ctx))
      .then((record) => {
        const outcome = record.state.outcome;
        finish(outcome.status === 'completed' ? undefined : new Error(outcome.status));
      }, finish);
    this.jobs.set(ref.id, { ticket, done });
  }
  async wakeBlocked() {
    if (this.closing) return;
    this.revision++;
    const { tasks } = await this.engine.inspect(ctx);
    for (const { record } of tasks) {
      if (record.kind !== name || record.state.status !== 'sleeping') continue;
      const key = (record.state.checkpoint as { key?: string }).key;
      if (key) await this.engine.signal(record.id, settledSignal, key, true, ctx);
    }
  }
  async cancel(id: string) {
    const job = this.jobs.get(id);
    if (job) await this.engine.abortTask(await job.ticket, ctx);
  }
  async close() {
    this.closing = true;
    const jobs = [...this.jobs.values()];
    // Shutdown is not a request to discard the user's unstarted work.
    // Commit registrations before closing; Durable releases all outstanding waits.
    await Promise.allSettled(jobs.map((j) => j.ticket));
    await this.engine.close(ctx);
    await Promise.allSettled(jobs.map((j) => j.done));
  }
}
