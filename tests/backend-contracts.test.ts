import { DEFAULT_RETRY_POLICY } from '@earendil-works/pi-durable';
import { listenBrowserHttp } from '../packages/kernel/http-listener.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { profileSchema } from '../packages/contracts/index.ts';
import { PiBackend } from '../packages/backends/pi.ts';
import { setup } from './helpers.ts';

test('embedded pi completes a genuine tool loop against a local synthetic model', { timeout: 60000 }, async (t) => {
  const app = await setup(t);
  let calls = 0, failuresAfterTool = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const request = JSON.parse(body);
    calls++;
    if (calls > 1 && failuresAfterTool > 0) {
      failuresAfterTool--;
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Synthetic upstream failure' } })); return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const frame = (data: any) =>
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'local',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'synthetic',
            choices: [{ index: 0, ...data }],
          }) +
          '\n\n',
      );
    if (calls === 1) {
      assert(request.tools.some((tool: any) => tool.function.name === 'system_status'));
      frame({
        delta: {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'call-one',
              type: 'function',
              function: { name: 'system_status', arguments: '{}' },
            },
          ],
        },
        finish_reason: null,
      });
      frame({ delta: {}, finish_reason: 'tool_calls' });
    } else {
      assert(request.messages.some((m: any) => m.role === 'tool'));
      frame({
        delta: { role: 'assistant', content: 'pi tool loop completed' },
        finish_reason: null,
      });
      frame({ delta: {}, finish_reason: 'stop' });
    }
    const promptTokens = calls === 1 ? 80 : 120;
    const completionTokens = calls === 1 ? 7 : 11;
    res.write('data: ' + JSON.stringify({ choices: [], usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
      prompt_cache_hit_tokens: calls === 1 ? 0 : 64,
    } }) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  await listenBrowserHttp(server);
  t.after(() => new Promise<void>((r) => server.close(() => r())));
  const profile = profileSchema.parse({
    id: 'pi',
    name: 'local',
    kind: 'pi',
    endpoint: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    model: 'synthetic',
    reasoning: 'off',
  });
  const result = await new PiBackend(app.registry, async () => undefined).generate({
    profile,
    messages: [
      { role: 'system', text: 'Test safely using the available read tools.' },
      { role: 'user', text: 'Check system status.' },
    ],
    requestId: 'pi-one',
    contextDetails: [{ group: 'prefix', source: 'fixture', tokens: 10 }],
    signal: new AbortController().signal,
  });
  assert.equal(result.text, 'pi tool loop completed');
  assert.equal(calls, 2);
  assert.equal(result.metrics?.modelSteps, 2);
  assert.equal(result.metrics?.inputTokens, 120);
  assert.deepEqual(result.metrics?.totalUsage, { input: 200, output: 18, cacheRead: 64, cacheWrite: 0 });
  assert.equal(result.metrics?.cacheHitPercent, 32);
  assert((result.metrics?.tokensPerSecond ?? 0) > 0);
  assert(Object.values(result.metrics?.context ?? {}).every((count) => count > 0));
  assert(result.metrics?.details?.some((item) => item.group === 'tools' && item.source === 'system_status'));
  assert(result.metrics?.details?.some((item) => item.group === 'turn' && item.source === 'execution'));
  calls = 0; failuresAfterTool = 1;
  const transcript: string[] = [];
  const recovered = await new PiBackend(app.registry, async () => undefined).generate({ profile,
    messages: [{ role: 'user', text: 'Check system status.' }], requestId: 'pi-recovered',
    onTranscript: message => { transcript.push(message.role); return String(transcript.length); },
    signal: new AbortController().signal });
  assert.equal(recovered.text, result.text);
  assert.deepEqual(recovered.metrics?.totalUsage, result.metrics?.totalUsage);
  assert.equal(calls, 3);
  assert.deepEqual(transcript, ['assistant', 'toolResult', 'assistant']);
  calls = 0; failuresAfterTool = DEFAULT_RETRY_POLICY.maxRetries + 1;
  await assert.rejects(new PiBackend(app.registry, async () => undefined).generate({ profile,
    messages: [{ role: 'user', text: 'Check system status.' }], requestId: 'pi-failure-usage',
    signal: new AbortController().signal }), (error: any) => {
      assert.deepEqual(error.metrics?.totalUsage, { input: 80, output: 7, cacheRead: 0, cacheWrite: 0 });
      return true;
    });
  assert.equal(calls, 2 + DEFAULT_RETRY_POLICY.maxRetries);
});

test('pi can generate from an application signal without changing its author to human', async (t) => {
  const app = await setup(t);
  let observed = false;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    const ordered = input.messages.map((m: any) => JSON.stringify(m.content));
    observed =
      ordered.length === 4 &&
      ordered.every((text: string, i: number) =>
        text.includes(['PI_STABLE', 'PI_HISTORY', 'PI_PER_TURN', 'APP_EVENT_PI'][i]),
      ) &&
      input.messages.some(
        (m: any) => m.role === 'system' && JSON.stringify(m.content).includes('APP_EVENT_PI'),
      ) &&
      !input.messages.some(
        (m: any) => m.role === 'user' && JSON.stringify(m.content).includes('APP_EVENT_PI'),
      );
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(
      'data: ' +
        JSON.stringify({
          id: 'one',
          usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: 'pi application reply' },
              finish_reason: 'stop',
            },
          ],
        }) +
        '\n\ndata: [DONE]\n\n',
    );
  });
  await listenBrowserHttp(server);
  t.after(() => new Promise<void>((r) => server.close(() => r())));
  const profile = profileSchema.parse({
    id: 'pi-event',
    name: 'Fixture',
    kind: 'pi',
    endpoint: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    model: 'synthetic',
    reasoning: 'off',
  });
  const result = await new PiBackend(app.registry, async () => undefined).generate({
    profile,
    messages: [
      { role: 'system', text: 'PI_STABLE' },
      { role: 'assistant', id: 'old', text: 'PI_HISTORY' },
      { role: 'system', context: 'turn', text: 'PI_PER_TURN' },
      { role: 'system', text: 'APP_EVENT_PI: comment briefly on the current observation.' },
    ],
    requestId: 'event',
    signal: new AbortController().signal,
  });
  assert.equal(result.text, 'pi application reply');
  assert.equal(result.metrics?.inputTokens, 20);
  assert.equal(result.metrics?.cacheHitPercent, undefined);
  assert(observed);
});
