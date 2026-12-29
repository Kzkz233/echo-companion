import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { PiBackend } from '../packages/backends/pi.ts';
import { AcpBackend } from '../packages/backends/acp.ts';
import { conversationPermissions } from '../packages/contracts/interaction.ts';
import { profileSchema } from '../packages/contracts/index.ts';
import { Registry } from '../packages/kernel/registry.ts';
import { setup } from './helpers.ts';

for (const kind of ['pi', 'codex', 'dsh'] as const)
  test(`${kind} honors the caller deadline beyond thirty minutes while progress continues`, async (t) => {
    const now = Date.now.bind(Date);
    let elapsed = 0;
    t.mock.method(Date, 'now', () => now() + elapsed);
    const progress = () => {
      elapsed = 31 * 60000;
    };
    const app = await setup(t, []);
    const lifetime = new AbortController();
    t.after(() => lifetime.abort());
    if (kind === 'pi') {
      const timers: NodeJS.Timeout[] = [];
      const server = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const delta = () =>
          res.write(
            'data: ' +
              JSON.stringify({
                id: 'fixture',
                model: 'synthetic',
                choices: [
                  {
                    index: 0,
                    delta: { role: 'assistant', content: 'Progress ' },
                    finish_reason: null,
                  },
                ],
              }) +
              '\n\n',
          );
        for (const delay of [50, 150, 650, 1150]) timers.push(setTimeout(delta, delay));
        timers.push(
          setTimeout(
            () =>
              res.end(
                'data: ' +
                  JSON.stringify({
                    id: 'fixture',
                    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                  }) +
                  '\n\ndata: [DONE]\n\n',
              ),
            1500,
          ),
        );
      });
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      t.after(
        () =>
          new Promise<void>((done) => {
            timers.forEach(clearTimeout);
            server.closeAllConnections();
            server.close(() => done());
          }),
      );
      const backend = new PiBackend(new Registry(), async () => undefined);
      const profile = profileSchema.parse({
        id: kind,
        name: 'Fixture',
        kind,
        model: 'synthetic',
        timeoutMs: 2000,
        endpoint: `http://127.0.0.1:${(server.address() as any).port}/v1`,
      });
      const result = await backend.generate({
        profile,
        requestId: 'long',
        toolPolicy: 'none',
        messages: [{ role: 'user', text: 'Continue working' }],
        onDelta: progress,
        signal: lifetime.signal,
      });
      assert.match(result.text, /Progress/);
      const cancelled = new AbortController();
      await assert.rejects(
        backend.generate({
          profile,
          requestId: 'cancel',
          toolPolicy: 'none',
          messages: [{ role: 'user', text: 'Fixture' }],
          onDelta: () => cancelled.abort(),
          signal: cancelled.signal,
        }),
      );
      return;
    }
    const script = join(app.runtime, 'fake-host.mjs');
    await writeFile(script,`import readline from 'node:readline';const send=v=>console.log(JSON.stringify(v));
for await (const line of readline.createInterface({input:process.stdin})) {
 const {method,id}=JSON.parse(line);
 if(method==='initialize')send({id,result:{protocolVersion:1}});
 if(method==='session/new')send({id,result:{sessionId:'host'}});
 if(method==='session/prompt'){
 for (const delay of [50,150,650,1150])setTimeout(()=>send({method:'session/update',params:{sessionId:'host',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Progress '}}}}),delay);
 setTimeout(()=>send({id,result:{stopReason:'end_turn'}}),1500);}
}`);
    const backend=new AcpBackend(app.runtime,{kind,launch:async()=>({command:process.execPath,args:[script]})});
    app.router.backends.set(kind, backend);
    t.after(() => backend.close());
    const profile = profileSchema.parse({
      id: kind,
      name: 'Fixture',
      kind,
      model: 'default',
      command: process.execPath,
      args: [script],
      timeoutMs: 1000,
      provider: 'deepseek-official',
    });
    const shared={principal:{conversationId:'c',personaId:'p'},permissions:conversationPermissions.parse({})};
    const result = await backend.generate({
      profile,
      ...shared,
      requestId: 'long',
      onDelta: progress,
      onItem: progress,
      messages: [{ role: 'user', text: 'Continue working' }],
      signal: lifetime.signal,
    });
    assert.match(result.text, /Progress/);
    const cancelled = new AbortController();
    await assert.rejects(
      backend.generate({
        profile,
        ...shared,
        requestId: 'cancel',
        messages: [{ role: 'user', text: 'Cancel fixture' }],
        signal: cancelled.signal,
        onDelta: () => cancelled.abort(),
        onItem: () => cancelled.abort(),
      }),
    );
  });
