import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { setup, FakeBackend, conversation } from './helpers.ts';
import { serve } from '../apps/server/http.ts';
import { internal, Registry } from '../packages/kernel/registry.ts';
import { CliAccess } from '../packages/kernel/cli-access.ts';
import { workBridge } from '../packages/kernel/work-bridge.ts';
import { z } from 'zod';
import { profileSchema } from '../packages/contracts/index.ts';
import { settings } from '../plugins/delegation/config.ts';
import { authorizeExecution } from '../plugins/delegation/authorization.ts';

test('external applications cannot reuse a desktop login, grant themselves actions or fall back to the owner', async (t) => {
  const app = await setup(t);
  const http = await serve(app, { webRoot: app.project });
  t.after(() => http.close());
  const url = 'http://127.0.0.1:' + http.port;
  const call = (method: string, input = {}) =>
    app.registry.call('cliAccess.' + method, input, { ...internal, kind: 'ui' });
  const post = (key: string, method: string, params = {}, path = '/cli') =>
    fetch(url + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  await assert.rejects(
    app.registry.call(
      'cliAccess.save',
      { name: 'fake', enabled: true, scopes: [] },
      { ...internal, kind: 'cli' },
    ),
  );
  await assert.rejects(call('save', { name: 'bad', enabled: true, scopes: ['system.write'] }));
  const created = await call('save', {
    name: 'Fixture',
    enabled: true,
    scopes: ['knowledge.read'],
  });
  const key = created.key;
  assert.equal((await post(http.token, 'doctor')).status, 401);
  for (const caller of [http.ownerToken, key])
    assert.equal((await post(caller, 'system.bootstrap', {}, '/rpc')).status, 401);
  const catalog = await call('list');
  assert(!JSON.stringify(catalog).includes(key));
  assert(
    !(await readFile(join(app.runtime, 'credentials', 'cli-access.json'), 'utf8')).includes(key),
  );
  assert.equal((await post(key, 'operation', { name: 'knowledge vaults', input: {} })).status, 200);
  const listing: any = await (await post(key, 'commands')).json();
  assert(listing.result.some((c: any) => c.id === 'knowledge search'));
  assert(!listing.result.some((c: any) => c.id === 'knowledge delete' || c.id === 'mail list'));
  for (const [method, params] of [
    ['lifecycle.request', { action: 'restart' }],
    ['command', { id: 'knowledge.pipeline.status' }],
    ['operation', { name: 'knowledge delete', input: {}, confirm: true, requestId: 'rm' }],
    ['operation', { name: 'mail list', input: {} }],
  ] as const)
    assert.equal((await post(key, method, params)).status, 409);
  await writeFile(
    join(app.runtime, 'cli-owner.json'),
    JSON.stringify({ url, token: http.ownerToken }),
  );
  await writeFile(join(app.runtime, 'cli-endpoint.json'), JSON.stringify({ url }));
  const command = (token: string) =>
    promisify(execFile)(
      process.execPath,
      [
        '--import',
        'tsx',
        'apps/cli/main.ts',
        '--data-dir',
        app.runtime,
        '--client',
        'update',
        'status',
        '--json',
      ],
      { cwd: app.project, windowsHide: true, env: { ...process.env, ECHO_CLI_KEY: token } },
    );
  assert.equal(JSON.parse((await command(key)).stdout).client, 'Fixture');
  await call('revoke', { id: created.id });
  await assert.rejects(command(key), (e: any) => /已撤销/.test(JSON.parse(e.stdout).error));
  await assert.rejects(command(''), (e: any) => /ECHO_CLI_KEY/.test(JSON.parse(e.stdout).error));
  assert.equal((await post(key, 'doctor')).status, 401);
});

test('worker client stays scoped across runs and loses access on session end or revocation', async (t) => {
  const app = await setup(t),
    http = await serve(app, { webRoot: app.project });
  t.after(() => http.close());
  const profile = profileSchema.parse({
    id: 'fixture',
    kind: 'dsh',
    name: 'fixture',
    command: process.execPath,
    model: 'default',
  });
  const access = app.cliAccess;
  const session = access.worker(profile);
  const first = access.authenticate(session.env.ECHO_CLI_KEY!)!;
  assert.deepEqual(first.scopes, []);
  await app.registry.call(
    'cliAccess.save',
    { id: first.id, name: 'Example', enabled: true, scopes: ['knowledge.read'] },
    { ...internal, kind: 'ui' },
  );
  session.release();
  assert(!access.authenticate(session.env.ECHO_CLI_KEY!));
  const next = access.worker(profile);
  assert.deepEqual(access.authenticate(next.env.ECHO_CLI_KEY!)?.scopes, ['knowledge.read']);
  assert.deepEqual(
    access.authenticate(access.worker({ ...profile, command: 'different' }).env.ECHO_CLI_KEY!)
      ?.scopes,
    [],
  );
  await app.registry.call('cliAccess.revoke', { id: first.id }, { ...internal, kind: 'ui' });
  assert(!access.authenticate(next.env.ECHO_CLI_KEY!));
  assert(!access.authenticate(access.worker(profile).env.ECHO_CLI_KEY!));
});

test('worker tool permission follows the live grant, not a cached catalog or an old ticket', async (t) => {
  const app = await setup(t, []);
  const c = conversation(app, { kind: 'worker' });
  const id = 'test-run';
  app.store.createRun({
    id,
    requestId: id,
    conversationId: c.id,
    profileId: 'test',
    epoch: 1,
    state: 'running',
    input: 'fixture',
    source: 'delegation',
    createdAt: new Date().toISOString(),
    meta: {},
  });
  const grant = {
    active: true,
    owner: 'sample',
    taskId: 'one',
    taskType: 'sample.task',
    permissions: ['sample.read'],
    toolNames: ['sample.lookup'],
  };
  app.store.put('work-authorities', c.id, grant);
  const registry = new Registry();
  const remove = registry.register({
    name: 'sample.lookup',
    owner: 'sample',
    description: 'fixture',
    input: z.object({}),
    output: z.boolean(),
    permission: 'sample.read',
    agentTool: true,
    run: () => true,
  });
  const access = new CliAccess(app.runtime, (r, url, ticket) =>
    workBridge(
      app.store,
      registry,
      () => new Set(['sample.read']),
      r.principal!,
      r.signal,
      url,
      ticket,
    ),
  );
  access.listen('http://127.0.0.1:1');
  const profile = app.router.profile('test');
  const client = access.worker(profile, {
    profile,
    messages: [],
    requestId: id,
    signal: new AbortController().signal,
    principal: { personaId: c.personaId, conversationId: c.id, runId: id },
  });
  const tset = client.taskTools!;
  const ticket = tset.server.env.find((v) => v.name === 'ECHO_WORK_TICKET')!.value;
  const invoke = access.authenticate(ticket)!.work!;
  assert(tset.allows('sample_lookup'));
  assert(!tset.allows('sample_other'));
  app.store.put('work-authorities', c.id, { ...grant, toolNames: [] });
  assert(!tset.allows('sample_lookup'));
  await assert.rejects(invoke('work.call', { tool: 'sample_lookup', input: {} }), /未授权/);
  app.store.put('work-authorities', c.id, grant);
  assert.equal(await invoke('work.call', { tool: 'sample_lookup', input: {} }), true);
  client.release();
  assert(!tset.allows('sample_lookup'));
  assert(!access.authenticate(ticket));
  const next = access.worker(profile, {
    profile,
    messages: [],
    requestId: id,
    signal: new AbortController().signal,
    principal: { personaId: c.personaId, conversationId: c.id, runId: id },
  });
  assert(next.taskTools!.allows('sample_lookup'));
  remove();
  assert(!next.taskTools!.allows('sample_lookup'));
  next.release();
});

test('only native sandbox workers can inherit terminal approval without project write', async (t) => {
  const app = await setup(t, []);
  const policy = settings.parse({ authorizationVersion: 3, terminal: true, approvals: 'ask' });
  const run = (request = {}, native = true, p = policy) =>
    authorizeExecution(app.store, 'fixture', 'test', p, request, () => native);
  assert.equal((await run()).terminal, true);
  assert.equal((await run()).write, false);
  assert.equal((await run({ terminal: false })).terminal, false);
  assert.equal((await run({}, false)).terminal, false);
  assert.equal((await run({}, true, { ...policy, approvals: 'deny' })).terminal, false);
  await assert.rejects(run({ terminal: true }, true, { ...policy, terminal: false }), /终端/);
});

test('concurrent host questions pause the execution deadline once without resetting it', async (t) => {
  const app = await setup(t, []),
    parent = conversation(app),
    backend = new FakeBackend();
  app.router.backends.set('api', backend);
  const sessions = app.router.workSessions;
  const work = sessions.register({
    id: 'wait',
    personaId: parent.personaId,
    parentConversationId: parent.id,
    title: 'Fixture',
    origin: { owner: 'core', type: 'fixture', id: 'wait', name: 'Fixture' },
  });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  t.mock.method(performance, 'now', () => Date.now());
  const step = async (n: number) => {
    t.mock.timers.tick(n);
    await Promise.resolve();
    await Promise.resolve();
  };
  let verified = false;
  backend.responder = async (r) => {
    await step(600);
    const promises = [1, 2].map((i) =>
      r.onInteraction!({ kind: 'approval', title: 'cmd ' + i }, r.signal),
    );
    for (const item of app.router.interactions.list(work.conversationId)) {
      await step(2000);
      assert(!r.signal.aborted);
      app.router.interactions.answer(work.conversationId, item.id, { decision: 'deny' });
    }
    await Promise.all(promises);
    await step(350);
    assert(!r.signal.aborted);
    await step(51);
    verified = r.signal.aborted;
    r.signal.throwIfAborted();
    return { text: 'unexpected' };
  };
  const run = await sessions.run(
    { id: 'wait', profileId: 'test', requestId: 'wait', text: 'test', timeoutMs: 1000 },
    new AbortController().signal,
  );
  assert(verified, run.error ?? 'Expected the remaining execution budget to expire');
  assert.equal(run.state, 'cancelled');
  t.mock.timers.reset();
});
