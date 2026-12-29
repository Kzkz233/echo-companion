import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { z } from 'zod';
import { PiBackend } from '../packages/backends/pi.ts';
import { generationProtocol } from '../packages/contracts/index.ts';
import { setup } from './helpers.ts';
import { listenBrowserHttp } from '../packages/kernel/http-listener.ts';

const ui = { kind: 'ui' as const, permissions: new Set(['*']) };
const sse = (data: Record<string, unknown>) =>
  (data.type ? 'event: ' + data.type + '\n' : '') + 'data: ' + JSON.stringify(data) + '\n\n';

function providerStream(protocol: string, output: string, tool?: string, truncated = false) {
  const args = '{}';
  if (protocol === 'openai-completions')
    return [
      sse({
        id: 'chatcmpl_test',
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              ...(tool
                ? {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_test',
                        type: 'function',
                        function: { name: tool, arguments: args },
                      },
                    ],
                  }
                : { content: output }),
            },
            finish_reason: tool ? 'tool_calls' : 'stop',
          },
        ],
      }),
      'data: [DONE]\n\n',
    ].join('');
  if (protocol === 'openai-responses') {
    const item = tool
      ? { id: 'fc_test', type: 'function_call', call_id: 'call_test', name: tool, arguments: '' }
      : { id: 'msg_test', type: 'message', role: 'assistant', content: [] };
    const done = tool
      ? { ...item, arguments: args }
      : { ...item, content: [{ type: 'output_text', text: output, annotations: [] }] };
    return [
      { type: 'response.output_item.added', output_index: 0, item },
      tool
        ? { type: 'response.function_call_arguments.delta', output_index: 0, delta: args }
        : { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: output },
      { type: 'response.output_item.done', output_index: 0, item: done },
      ...(!truncated
        ? [
            {
              type: 'response.completed',
              response: {
                id: 'resp_test',
                status: 'completed',
                output: [done],
                usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
              },
            },
          ]
        : []),
    ]
      .map(sse)
      .join('');
  }
  return [
    {
      type: 'message_start',
      message: {
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        model: 'fixture',
        content: [],
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: tool
        ? { type: 'tool_use', id: 'toolu_test', name: tool, input: {} }
        : { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: tool
        ? { type: 'input_json_delta', partial_json: args }
        : { type: 'text_delta', text: output },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: tool ? 'tool_use' : 'end_turn' },
      usage: { output_tokens: 2 },
    },
    ...(!truncated ? [{ type: 'message_stop' }] : []),
  ]
    .map(sse)
    .join('');
}

for (const protocol of generationProtocol.options)
  test(
    protocol + ' goes through the saved connection, tool loop and generation test',
    // The full matrix includes several DPAPI subprocesses and up to 15 HTTP requests.
    // Bound each call separately and allow for slow Windows startup under parallel CI load.
    { timeout: 60000 },
    async (t) => {
      const app = await setup(t, []);
      let toolRuns = 0,
        requests = 0;
      let serverError: unknown;
      let imageReply: 'match' | 'mismatch' | 'rejected' = 'match';
      let imageChecks = 0;
      app.registry.register({
        name: 'fixture.read',
        owner: 'core',
        description: 'Synthetic read',
        permission: 'fixture.read',
        agentTool: true,
        input: z.object({}),
        output: z.object({ fixture: z.string() }),
        run: () => {
          toolRuns++;
          return { fixture: 'read result' };
        },
      });
      const server = createServer(async (req, res) => {
        requests++;
        try {
          if (protocol === 'anthropic-messages') {
            assert.equal(req.headers['x-api-key'], 'fixture-key');
            assert.equal(req.headers['anthropic-version'], '2023-06-01');
          } else {
            assert.equal(req.headers.authorization, 'Bearer fixture-key');
          }
          if (req.method === 'GET') {
            assert.equal(req.url, '/v1/models');
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ data: [{ id: 'fixture' }] }));
            return;
          }
          const path = {
            'openai-completions': '/v1/chat/completions',
            'openai-responses': '/v1/responses',
            'anthropic-messages': '/v1/messages',
          }[protocol];
          assert.equal(req.url?.split('?')[0], path);
          let raw = '';
          for await (const chunk of req) raw += chunk;
          const data = JSON.parse(raw);
          assert.equal(data.stream, true);
          if (protocol === 'openai-responses') assert.equal(data.store, false);
          const turns = data.messages ?? data.input;
          const continuation = JSON.stringify(turns);
          let imageAnswer: string | undefined;
          if (continuation.includes('three bands of color')) {
            imageChecks++;
            if (imageReply === 'rejected') {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: { message: 'Image inputs are unsupported' } }));
              return;
            }
            const png = continuation.match(/iVBORw0KGgo[A-Za-z0-9+/=]+/)?.[0];
            assert(png);
            const { data: pixels, info } = await (await import('sharp')).default(Buffer.from(png,'base64')).removeAlpha().raw().toBuffer({resolveWithObject:true});
            const colors: Record<string,string> = {'255,0,0':'red','0,0,255':'blue','0,128,0':'green','255,255,0':'yellow','0,0,0':'black','255,255,255':'white'};
            imageAnswer = imageReply === 'mismatch' ? 'incorrect' : [48,144,240].map(x=>{
              const p=(info.width*64+x)*info.channels;
              return colors[Array.from(pixels.subarray(p,p+3)).join(',')];
            }).join(' ');
          }
          const isProbe = continuation.includes('Call echo_connection_test');
          if (isProbe) assert.equal(data.model, 'second-inference-model');
          const hasToolResult =
            protocol === 'openai-completions'
              ? turns.some((m: any) => m.role === 'tool')
              : protocol === 'openai-responses'
                ? turns.some(
                    (m: any) => m.type === 'function_call_output' && m.call_id === 'call_test',
                  )
                : turns.some(
                    (m: any) =>
                      Array.isArray(m.content) &&
                      m.content.some(
                        (part: any) =>
                          part.type === 'tool_result' && part.tool_use_id === 'toolu_test',
                      ),
                  );
          if (hasToolResult) assert(continuation.includes(isProbe ? 'ECHO_OK' : 'read result'));
          const toolName = isProbe ? 'echo_connection_test' : 'fixture_read';
          const wantsTool =
            !hasToolResult && (isProbe || continuation.includes('Read the fixture'));
          if (wantsTool)
            assert(data.tools.some((tool: any) => (tool.function?.name ?? tool.name) === toolName));
          if (continuation.includes('Check image')) assert(continuation.includes('aGk='));
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.end(
            providerStream(
              protocol,
              imageAnswer ?? (isProbe ? 'ECHO_OK' : 'Fixture reply'),
              wantsTool ? toolName : undefined,
              continuation.includes('Truncate fixture'),
            ),
          );
        } catch (error) {
          serverError = error;
          res.writeHead(500);
          res.end();
        }
      });
      await listenBrowserHttp(server);
      t.after(() => {
        server.closeAllConnections();
        return new Promise<void>((done) => server.close(() => done()));
      });
      const endpoint = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
      await app.secrets.set('fixture-credential', 'fixture-key');
      await app.router.inference.saveConnection({
        id: 'fixture-protocol',
        name: 'Fixture',
        adapterId: 'core.api',
        deployment: 'local',
        config: {
          endpoint,
          apiKeyRef: 'fixture-credential',
          ...(protocol === 'openai-completions' ? {} : { protocol }),
        },
      });
      await app.router.inference.saveModel({
        id: 'fixture-model',
        name: 'Fixture model',
        connectionId: 'fixture-protocol',
        model: 'fixture',
        generation: { enabled: true, inputs: ['text', 'image'] },
      });
      const profile = app.router.profile('fixture-model');
      assert.equal(profile.protocol, protocol);
      assert.equal((await app.api.listModels(profile))[0].id, 'fixture');
      const pi = new PiBackend(
        app.registry,
        async () => 'fixture-key',
        () => new Set(['fixture.read']),
      );
      // Each independent probe gets its full deadline, including after credential and image checks.
      const result = await pi.generate({
        profile,
        messages: [{ role: 'user', text: 'Read the fixture' }],
        requestId: 'fixture-pi',
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(result.text, 'Fixture reply');
      assert.equal(toolRuns, 1);
      await app.router.inference.saveModel({
        id: 'second-profile', name: 'Second saved model', connectionId: 'fixture-protocol',
        model: 'second-inference-model', generation: { enabled: true, inputs: ['text'] },
      });
      await assert.rejects(app.registry.call(
        'connections.test', { id: 'fixture-protocol', generation: true }, ui,
      ), { code: 'model_test_selection_required' });
      const check = await app.registry.call('profiles.testGeneration', { id: 'second-profile' }, ui);
      assert.equal(check.verified, 'generation');
      assert.equal(check.image, undefined);
      assert.equal(imageChecks, 0);
      assert.equal(check.toolCall, true);
      assert.equal(check.continued, true);
      const prior = await app.registry.call('profiles.lastGenerationTest', { id: 'second-profile' }, ui);
      assert.equal(prior.current, true);
      assert.equal(prior.result.at, check.at);
      const savedProbeModel = app.router.inference.models().find(m => m.id === 'second-profile')!;
      await app.router.inference.saveModel({ ...savedProbeModel, maxOutputTokens: 3333 });
      assert.equal((await app.registry.call('profiles.lastGenerationTest', { id: 'second-profile' }, ui)).current, false);
      await app.router.inference.saveModel({...savedProbeModel, generation:{ enabled:true, inputs:['text','image'] },
        ...(protocol === 'openai-completions' ? {reasoning:'high',reasoningStyle:'chat_template'} : {})});
      const imageCheck = () => app.registry.call('profiles.testGeneration',{id:'second-profile'},ui);
      const seen = await imageCheck();
      assert.equal(seen.ok, true);
      assert.deepEqual(seen.image, {ok:true});
      if (protocol === 'openai-completions') {
        assert.deepEqual(seen.reasoningRequest, {sent:true,fields:['chat_template_kwargs.enable_thinking'],accepted:true});
        imageReply = 'mismatch';
        const failed = await imageCheck();
        assert.equal(failed.ok, false);
        assert.equal(failed.image.ok, false);
        assert.equal(failed.textReceived, true);
        imageReply = 'rejected';
        const rejected = await imageCheck();
        assert.equal(rejected.ok, false);
        assert.equal(rejected.textReceived, true);
        assert.deepEqual(rejected.image, {ok: false, error: '模型接口返回 HTTP 400。'});
      }
      assert.equal(imageChecks, protocol === 'openai-completions' ? 3 : 1);
      assert.equal(check.model, 'second-inference-model');
      assert.equal(check.protocol, protocol);
      assert.equal(toolRuns, 1);
      const deltas: string[] = [];
      assert.equal(
        (
          await app.api.generate({
            profile,
            requestId: 'fixture-api',
            signal: AbortSignal.timeout(10000),
            onDelta: (value) => deltas.push(value),
            messages: [
              { role: 'system', text: 'Only report the image.' },
              {
                role: 'user',
                text: 'Check image',
                images: [{ mimeType: 'image/png', data: 'aGk=' }],
              },
            ],
          })
        ).text,
        'Fixture reply',
      );
      assert.equal(deltas.join(''), 'Fixture reply');
      if (protocol !== 'openai-completions') {
        await assert.rejects(
          app.api.generate({
            profile,
            requestId: 'fixture-truncated',
            signal: AbortSignal.timeout(10000),
            messages: [{ role: 'user', text: 'Truncate fixture' }],
          }),
          { code: 'provider_stream_lost', uncertain: true },
        );
      }
      assert.equal(serverError, undefined);
      const baselineRequests = protocol === 'openai-completions' ? 6 : 7;
      assert.equal(requests, baselineRequests + imageChecks * 3);
    },
  );
