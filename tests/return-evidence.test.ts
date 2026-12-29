import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, FakeBackend, submitFixtureReplies, until } from './helpers.ts';
import { serve } from '../apps/server/http.ts';
import { internal } from '../packages/kernel/registry.ts';
import { characterDraft } from '../plugins/persona/character-contracts.ts';
import { evidenceFor, summarize } from '../packages/kernel/execution-evidence.ts';
import { cliProof } from '../apps/server/cli-rpc.ts';

test('a scoped CLI success reaches only its owning handoff, without tool logs or automatic acceptance', async (t) => {
  const app = await setup(t),
    backend = new FakeBackend();
  app.router.backends.set('api', backend);
  const http = await serve(app, { webRoot: app.project });
  t.after(() => http.close());
  const call = (name: string, input: any) => app.registry.call(name, input, internal);
  const role = await call('persona.character.commit', {
    requestId: 'proof-role',
    draft: characterDraft.parse({
      persona: { id: 'proof', name: 'Fixture', prompt: 'Synthetic' },
      profileId: 'test',
      features: ['delegation'],
      configurations: { delegation: { authorizationVersion: 3, reportOnCompletion: true } },
    }),
  });
  let input = '',
    attempt = 0;
  backend.responder = async (r) => {
    if (r.principal?.conversationId.startsWith('worker-')) {
      attempt++;
      if (attempt === 1) {
        const client = app.cliAccess.worker(r.profile, r);
        const key = client.env.ECHO_CLI_KEY!;
        const send = (method: string) =>
          fetch('http://127.0.0.1:' + http.port + '/cli', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + key },
            body: JSON.stringify({ jsonrpc: '2.0', method, id: 1, params: {} }),
          });
        try {
          assert.equal((await send('lifecycle.request')).status, 409);
          assert.equal((await send('update.status')).status, 200);
          assert.equal((await send('update.status')).status, 200);
        } finally {
          client.release();
        }
        r.onItem!({
          id: '1',
          kind: 'command',
          state: 'completed',
          title: 'SECRET COMMAND',
          text: 'SECRET RAW LOG',
          detail: 'SECRET ARGUMENT',
        });
        r.onItem!({ id: '2', kind: 'tool', state: 'running', text: 'SECRET OPEN TOOL' });
        r.onItem!({ id: '3', kind: 'thinking', text: 'SECRET THOUGHT' });
      }
      return { text: 'result only' };
    }
    input = r.messages.at(-1)!.text;
    return submitFixtureReplies(r);
  };
  const task = await call('delegation.request', {
    conversationId: role.mainConversationId,
    requestId: 'proof-task',
    goal: 'Fixture',
    acceptance: 'check',
  });
  await until(() => !!input);
  assert.match(input, /update\.status/);
  assert.match(input, /"count":2/);
  assert.match(input, /"unconfirmed":1/);
  assert.doesNotMatch(input, /SECRET|lifecycle.request|ec_\w{20}/);
  const current = app.store.document<any>('delegated-tasks', task.id)!;
  assert.equal(current.acceptanceStatus, 'pending');
  const ref = { workSessionId: task.id, executionRunId: current.runId };
  assert(evidenceFor(app.store, role.mainConversationId, ref));
  assert(!evidenceFor(app.store, 'another-parent', ref));
  assert(!evidenceFor(app.store, role.mainConversationId, ref, { type: 'other', id: task.id }));
  await until(() => !app.router.isBusy(role.mainConversationId));
  input = '';
  await call('delegation.review', {
    taskId: task.id,
    attempt: 1,
    conversationId: role.mainConversationId,
    decision: 'needs-work',
    text: 'Check again',
  });
  await call('delegation.resume', {
    taskId: task.id,
    requestId: 'rework',
    conversationId: role.mainConversationId,
    text: 'Return only the result',
  });
  await until(() => !!input);
  assert.doesNotMatch(input, /update\.status/);
  assert.equal(attempt, 2);
});
test('receipt allowlist projects builds, not app names, arbitrary identifiers or paths', () => {
  const body = {
    desktop: { version: '0.1.1' },
    backend: { version: '0.1.1', buildId: '12345678-aaaa-bbbb-cccc' },
    consistent: true,
    client: 'private',
    root: 'private',
  };
  assert.deepEqual(cliProof('update.status', {}, body), {
    name: 'update.status',
    build: { desktop: '0.1.1', backend: '0.1.1', revision: '12345678', consistent: true },
  });
  assert.deepEqual(
    cliProof('update.status', {}, { ...body, backend: { ...body.backend, buildId: 'private' } }),
    { name: 'update.status' },
  );
  assert.equal(cliProof('operation', { name: 'knowledge save', dryRun: true }, {}), undefined);
  assert.equal(summarize([], [], 0), undefined);
});
