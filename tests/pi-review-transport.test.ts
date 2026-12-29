import { DEFAULT_RETRY_POLICY } from '@earendil-works/pi-durable';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { z } from 'zod';
import { PiBackend } from '../packages/backends/pi.ts';
import { profileSchema } from '../packages/contracts/index.ts';
import { conversationPermissions } from '../packages/contracts/interaction.ts';
import { setup } from './helpers.ts';

test('Responses uses real reasoning data from either stream or terminal output for tool continuation', async t => {
  const app = await setup(t, []);
  let toolExecutions = 0;
  app.registry.register({
    owner: 'core', name: 'fixture.replay', description: 'Read a synthetic value',
    permission: 'fixture.read', input: z.object({}), output: z.unknown(), agentTool: true,
    run: () => { toolExecutions++; return { value: 'ECHO_OK' }; },
  });
  const transcript: any[] = [];
  const reasoning = { type: 'reasoning', id: 'rs_fixture', summary: [{ type: 'summary_text', text: 'Display summary' }] };
  const nativeText = [{ type: 'reasoning_text', text: 'Complete reasoning, preserved verbatim. ' }];
  const call = (name: string) => ({
    type: 'function_call', id: 'fc_fixture', name, arguments: '{}', call_id: 'call_fixture',
  });
  const reply = [{ type: 'message', id: 'msg_fixture', role: 'assistant',
    status: 'completed', content: [{ type: 'output_text', text: 'ECHO_OK' }] }];
  for (const source of ['delta', 'terminal', 'encrypted', 'summary-only', 'rejected']) {
    const wireRequests: any[] = [];
    const providerReasoning = source === 'encrypted' ? { ...reasoning, encrypted_content: 'fixture-opaque' } : reasoning;
    const server = createServer(async (req, res) => {
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      wireRequests.push(body);
      if (source === 'rejected' && wireRequests.length > 1) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ type: 'upstream_error', message: 'The reasoning_text in thinking mode must be passed back.' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (wireRequests.length > 1) {
        const item = reply[0];
        res.end(event({ type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } }) +
          event({ type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'ECHO_OK' }) +
          event({ type: 'response.output_item.done', output_index: 0, item }) +
          event({ type: 'response.completed', response: { id: 'resp_fixture', status: 'completed', output: reply } }));
        return;
      }
      const probe = JSON.stringify(body.input).includes('echo_connection_test');
      const toolCall = call(probe ? 'echo_connection_test' : 'fixture_replay');
      const wireItems = [providerReasoning, toolCall];
      if (source === 'encrypted' || source === 'summary-only' || source === 'rejected') {
        res.end(output(wireItems));
        return;
      }
      const parts = [
        event({type: 'response.output_item.added', output_index: 0, item: { ...reasoning, summary: [] }}),
        ...(source === 'delta' ? [
          event({type: 'response.reasoning_text.delta', output_index: 0, content_index: 0, item_id: reasoning.id, delta: 'Complete reasoning, '}),
          event({type: 'response.reasoning_text.delta', output_index: 0, content_index: 0, item_id: reasoning.id, delta: 'preserved verbatim. '}),
        ] : []),
        event({type: 'response.output_item.done', output_index: 0, item: reasoning}),
        event({type: 'response.output_item.added', output_index: 1, item: { ...toolCall, arguments: '' }}),
        event({type: 'response.output_item.done', output_index: 1, item: toolCall}),
        event({type: 'response.completed', response: { id: 'resp_fixture', status: 'completed',
          output: source === 'terminal' ? [{ ...reasoning, content: nativeText }, toolCall] : wireItems,
          usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110 } }}),
      ];
      res.end(parts.join(''));
    });
    await new Promise<void>(done => server.listen(0,'127.0.0.1',done));
    try {
      const profile = profileSchema.parse({ id: 'fixture-replay', kind: 'pi', name: 'Fixture', model: 'synthetic',
        protocol: 'openai-responses', reasoningStyle: source === 'encrypted' ? 'effort' : 'deepseek', reasoning: 'high',
        endpoint: 'http://127.0.0.1:' + (server.address() as {port:number}).port });
      if (source === 'summary-only') {
        const probe = await app.api.checkGeneration(profile, AbortSignal.timeout(5000));
        assert(probe.toolCall && probe.note?.includes('只返回思考摘要'));
      } else {
        const pi = new PiBackend(app.registry, async () => 'fixture-secret', () => new Set(['fixture.read']));
        const promise = pi.generate({
          profile, requestId: 'fixture-replay-' + source, messages: [{ role: 'user', text: 'Read the fixture' }],
          permissions: conversationPermissions.parse({ pi: { tools: 'none', echoTools: 'granted' } }),
          onTranscript: message => String(transcript.push(message)),
          signal: AbortSignal.timeout(5000),
        });
        if (source === 'rejected') {
          await assert.rejects(promise, { code: 'provider_reasoning_replay' });
        } else assert.equal((await promise).text, 'ECHO_OK');
      }
      assert.equal(wireRequests.length, 2);
      const wire = wireRequests[1];
      assert.equal(wire.reasoning.effort, 'high');
      const replay = wire.input.find((item: any) => item.type === 'reasoning');
      const expected = source === 'delta' || source === 'terminal'
        ? { ...reasoning, content: nativeText }
        : providerReasoning;
      assert.deepEqual(replay, expected);
      assert.deepEqual(wire.input.filter((item: any) => /function_call/.test(item.type)).map((item: any) => item.call_id), ['call_fixture','call_fixture']);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
    }
  }
  assert.equal(toolExecutions,4);
  assert.equal(transcript.filter(message => message.role === 'assistant' && message.content.some((block: any) =>
    block.type === 'thinking' && JSON.parse(block.thinkingSignature)?.content?.[0]?.text === nativeText[0].text)).length,2);
});

const event = (value: object) => 'data: ' + JSON.stringify(value) + '\n\n';
function output(items: any[]) {
  return items.map((item, output_index) => event({ type: 'response.output_item.added', output_index,
    item: { ...item, ...(item.type === 'function_call' ? { arguments: '' } : { content: [] }) } }) +
    event({ type: 'response.output_item.done', output_index, item })).join('') +
    event({ type: 'response.completed', response: { id: 'resp_fixture', status: 'completed', output: items,
      usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110 } } });
}

test('Responses retries the failing step after compaction while retaining executed tools and transcript pairs', { timeout: 60000 }, async t => {
  const app = await setup(t, []);
  let tools = 0, summaries = 0;
  app.registry.register({ owner: 'core', name: 'fixture.read', description: 'Synthetic read',
    permission: 'fixture.read', agentTool: true, input: z.object({ part: z.number() }), output: z.unknown(),
    run: ({ part }) => { tools++; return part === 1 ? 'a'.repeat(32000) : part === 2 ? 'b'.repeat(156000) : { staged: true }; } });
  const requests: any[] = [], items: any[] = [];
  const server = createServer(async (req, res) => {
    let text = ''; for await (const part of req) text += part;
    const body = JSON.parse(text); requests.push(body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'x-request-id': 'fixture-request' });
    if (JSON.stringify(body.input).includes('归纳此前执行过程')) {
      summaries++;
      res.end(output([{ id: 'summary_fixture', type: 'message', role: 'assistant',
        content: [{ type: 'output_text', text: 'Earlier material was read. Continue the current task.' }] }]));
    } else if (requests.length === 1) {
      res.end(output([1, 2].map(part => ({ id: 'item_fixture_' + part, type: 'function_call',
        call_id: 'call_fixture_' + part, name: 'fixture_read', arguments: JSON.stringify({ part }) }))));
    } else if (tools === 2) {
      res.end(output([{ id: 'item_fixture_3', type: 'function_call', call_id: 'call_fixture_3',
        name: 'fixture_read', arguments: '{"part":3}' }]));
    } else {
      res.end(event({ type: 'response.failed', response: { id: 'resp_failure', status: 'failed',
        error: { code: 'upstream_error', message: 'Upstream request failed' } } }));
    }
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }));
  const pi = new PiBackend(app.registry, async () => 'fixture-secret', () => new Set(['fixture.read']));
  const profile = profileSchema.parse({ id: 'fixture', kind: 'pi', name: 'Fixture', model: 'synthetic',
    protocol: 'openai-responses', reasoningStyle: 'deepseek', reasoning: 'inherit', maxOutputTokens: 128000,
    contextChars: 256000, endpoint: `http://127.0.0.1:${(server.address() as any).port}` });
  await assert.rejects(pi.generate({ profile, requestId: 'review-transport-fixture',
    messages: [{ role: 'system', text: 'Stable fixture role' }, { role: 'user', text: 'Earlier material '.repeat(10000) }],
    compaction: { triggerTokens: 256000, keepRecentPercent: 10 },
    permissions: conversationPermissions.parse({ pi: { tools: 'none', echoTools: 'granted' } }),
    onItem: item => items.push(item), signal: AbortSignal.timeout(50000) }), /upstream_error: Upstream request failed/);
  assert.equal(tools, 3);
  assert.equal(summaries, 1);
  assert.equal(requests.length, 4 + DEFAULT_RETRY_POLICY.maxRetries);
  assert.deepEqual(requests.at(-1).input, requests.at(-3).input);
  assert.equal(items.filter(item => item.id.startsWith('model-retry-')).length, DEFAULT_RETRY_POLICY.maxRetries);
  assert(items.some(item => item.id === 'context-compaction' && item.state === 'completed'));
  const diagnostic = JSON.parse(items.find(item => item.id === 'provider-request-failure').detail);
  assert.equal(diagnostic.protocol, 'openai-responses');
  assert.equal(diagnostic.step, 3);
  assert.equal(diagnostic.httpStatus, 200);
  assert.equal(diagnostic.errorCode, 'upstream_error');
  assert.equal(diagnostic.terminalEvent, 'response.failed');
  assert.equal(diagnostic.maxOutputTokens, 128000);
  assert.equal(diagnostic.responseHeaders['x-request-id'], 'fixture-request');
  assert.equal(diagnostic.bytes, Buffer.byteLength(JSON.stringify(requests.at(-1))));
  assert(!JSON.stringify(diagnostic).includes('fixture-secret'));
  assert(!JSON.stringify(diagnostic).includes('Earlier material'));
  for (const body of requests) {
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.equal(body.max_output_tokens, 128000);
    assert(!body.input.some((item: any) => item.role === 'developer'));
    const calls = body.input.filter((item: any) => item.type === 'function_call').map((item: any) => item.call_id).sort();
    const results = body.input.filter((item: any) => item.type === 'function_call_output').map((item: any) => item.call_id).sort();
    assert.deepEqual(calls, results);
    assert.equal(new Set(calls).size, calls.length);
  }
});

test('persistent HTTP gateway failure stops at the runtime retry budget and records sanitized diagnostics', { timeout: 60000 }, async t => {
  const app = await setup(t, []);
  let requests = 0;
  const items: any[] = [];
  const server = createServer((_req, res) => {
    requests++;
    res.writeHead(504, { 'Content-Type': 'text/html', 'x-request-id': 'gateway-fixture',
      'set-cookie': 'fixture-private-cookie', 'authorization': 'fixture-private-key' });
    res.end('<html>Gateway timeout</html>');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }));
  const pi = new PiBackend(app.registry, async () => 'fixture-private-key');
  await assert.rejects(pi.generate({ profile: profileSchema.parse({ id: 'fixture', name: 'Fixture', kind: 'pi',
    protocol: 'openai-responses', model: 'fixture', endpoint: `http://127.0.0.1:${(server.address() as any).port}` }),
    messages: [{ role: 'user', text: 'Private synthetic message' }], toolPolicy: 'none',
    requestId: 'gateway-fixture', onItem: item => items.push(item), signal: AbortSignal.timeout(50000) }), /504/);
  assert.equal(requests, 1 + DEFAULT_RETRY_POLICY.maxRetries);
  const diagnostic = JSON.parse(items.find(item => item.id === 'provider-request-failure').detail);
  assert.equal(diagnostic.httpStatus, 504);
  assert.equal(diagnostic.responseHeaders['x-request-id'], 'gateway-fixture');
  assert(!JSON.stringify(diagnostic).match(/Private synthetic|private-key|private-cookie|<html>/));
});
