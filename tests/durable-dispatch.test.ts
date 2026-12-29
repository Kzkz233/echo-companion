import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { Application } from '../apps/server/application.ts';
import { internal } from '../packages/kernel/registry.ts';
import { snapshotDatabase } from '../packages/kernel/storage.ts';
import { DurableDispatch } from '../packages/orchestration/durable-dispatch.ts';
import { FakeBackend, project, setup, temporary, until } from './helpers.ts';

test('recovery waits for owner activation; one outstanding ticket is resumed exactly once', async (t) => {
  const a = join(await temporary(t), 'queue.sqlite'),
    b = join(await temporary(t), 'queue.sqlite');
  const ref = { id: 'job', attempt: 3 };
  let entered = false;
  const queue = await DurableDispatch.open(
    a,
    'fixture',
    async (_ref, signal) => {
      entered = true;
      await new Promise<void>((done) => signal.addEventListener('abort', () => done(), { once: true }));
    },
    () => {},
  );
  try {
    queue.start();
    queue.dispatch(ref);
    await until(() => entered);
    await snapshotDatabase(a, b);
  } finally {
    await queue.close();
  }
  const restored: unknown[] = [];
  const resume = await DurableDispatch.open(
    b,
    'fixture',
    async (ref) => {
      restored.push(ref);
    },
    () => {},
  );
  try {
    assert(resume.has('job'));
    assert.equal(restored.length, 0);
    resume.start();
    await until(() => !resume.has('job'));
    assert.deepEqual(restored, [ref]);
  } finally {
    await resume.close();
  }
  const idle = await DurableDispatch.open(
    b,
    'fixture',
    async (ref) => {
      restored.push(ref);
    },
    () => {},
  );
  try {
    assert(!idle.has('job'));
    idle.start();
  } finally {
    await idle.close();
  }
  assert.deepEqual(restored, [ref]);
});

test('a parked join survives a normal close and does not stall unrelated jobs', async t => {
  const db = join(await temporary(t),'queue.sqlite');
  const ref = (id:string) => ({id,attempt:1});
  const finished:string[]=[];
  const started:string[]=[];
  let checked=false;
  let hold=true;
  const open=()=>DurableDispatch.open(db,'fixture',async({id})=>{
    if(id==='guard' && hold) return {after:['external'],policy:'allSettled' as const};
    if(id==='follow' && !finished.includes('guard')){
      checked=true;
      return {after:['guard'],policy:'allSettled' as const};
    }
    started.push(id);
    finished.push(id);
  },()=>{});
  let q=await open();
  try{
    q.start();
    q.dispatch(ref('guard'));
    q.dispatch(ref('follow'));
    q.dispatch(ref('independent'));
    await until(()=>checked && !q.has('independent'));
    assert.deepEqual(started,['independent']);
    await q.close();
    q=await open();
    assert(q.has('guard')&&q.has('follow'));
    q.start();
    hold=false;
    await q.wakeBlocked();
    await until(()=>!q.has('follow'));
    assert.deepEqual(started,['independent','guard','follow']);
  }finally{await q.close()}
});

test('a lost external result is not replayed when a live ticket is recovered', async (t) => {
  const app = await setup(t),
    fake = new FakeBackend();
  app.router.backends.set('api', fake);
  fake.responder = async (req) =>
    new Promise((_done, reject) => {
      req.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    });
  const role = await app.registry.call(
    'persona.character.commit',
    {
      requestId: 'create',
      draft: {
        persona: { id: 'recovery', name: 'Recovery', prompt: 'Fixture' },
        features: ['delegation'],
        profileId: 'test',
        configurations: { delegation: { authorizationVersion: 3, reportOnCompletion: false } },
      },
    },
    internal,
  );
  const task = await app.registry.call(
    'delegation.request',
    {
      requestId: 'initial',
      conversationId: role.mainConversationId,
      goal: 'Read a synthetic reference',
      acceptance: 'Return evidence',
    },
    internal,
  );
  await until(() => fake.calls.length === 1);
  const copy = await temporary(t);
  for (const file of ['dispatch.sqlite', 'echo.sqlite'])
    await snapshotDatabase(join(app.runtime, file), join(copy, file));
  await app.registry.call(
    'delegation.cancel',
    { taskId: task.id, conversationId: role.mainConversationId },
    internal,
  );
  const resumed = await Application.create({ runtime: copy, project });
  try {
    const saved = () => resumed.store.document<any>('delegated-tasks', task.id)!;
    assert.equal(saved().state, 'unknown');
    assert.equal(saved().attempt, 1);
    assert.equal(
      resumed.store.runs().filter((run) => run.conversationId === task.workerConversationId).length,
      1,
    );
    await assert.rejects(
      resumed.registry.call(
        'delegation.resume',
        {
          taskId: task.id,
          conversationId: role.mainConversationId,
          text: 'Try again',
          requestId: 'repeat',
        },
        internal,
      ),
      /未知|核对/,
    );
    assert.equal(saved().attempt, 1);
  } finally {
    await resumed.close();
  }
});
