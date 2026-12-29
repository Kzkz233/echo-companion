import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Application } from '../apps/server/application.ts';
import { serve } from '../apps/server/http.ts';
import { listenBrowserHttp } from '../packages/kernel/http-listener.ts';
import { internal } from '../packages/kernel/registry.ts';
import { profileSchema } from '../packages/contracts/index.ts';
import { seedProfile, seedRoutes } from './inference-fixture.ts';

// Real local HTTP, Pi, tool registry, work sessions, channel and SQLite. Only
// the provider is scripted; it is deliberately unable to reach a real model.
const preview = process.argv[2];
const project = resolve('.');
const base = await mkdtemp(join(tmpdir(), 'echo-durable-smoke-'));
const runtime = join(base, 'data'),
  workspace = join(base, 'files');
await mkdir(workspace);
await writeFile(join(workspace, 'hours.txt'), '周末开放 10:00–18:00，17:30 停止入场。');
const errors: string[] = [];
let started = 0,
  corrections = 0,
  accepted = 0;
const calls = new Map<string, number>();
const server = createServer(async (req, res) => {
  if (req.method === 'GET') {
    res.end(JSON.stringify({ data: [{ id: 'demo' }] }));
    return;
  }
  try {
    let raw = '';
    for await (const bytes of req) raw += bytes;
    const input = JSON.parse(raw);
    const names = (input.tools ?? []).map((tool: any) => tool.function.name);
    const messages = input.messages;
    const tail = messages.at(-1);
    const body = JSON.stringify(tail.content);
    const emit = (delta: object, finish = 'stop') => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      res.end(
        'data: ' +
          JSON.stringify({
            id: 'demo',
            created: 1,
            model: 'demo',
            choices: [{ index: 0, finish_reason: finish, delta: { role: 'assistant', ...delta } }],
          }) +
          '\n\ndata: [DONE]\n\n',
      );
    };
    const tool = (name: string, args: unknown) => {
      assert(names.includes(name), name + ' unavailable');
      calls.set(name, (calls.get(name) ?? 0) + 1);
      emit(
        {
          tool_calls: [
            {
              index: 0,
              id: 'call_' + randomUUID(),
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        'tool_calls',
      );
    };
    const reply = (text: string) =>
      tool('echo_respond', { targetId: 'core.chat', phase: 'final', messages: [text] });
    const orig = [...messages].reverse().find((m) => m.role !== 'tool' && m.role !== 'assistant');
    const origin = typeof orig.content === 'string' ? orig.content : JSON.stringify(orig.content);
    const prior = messages.at(-2)?.tool_calls?.[0]?.function?.name;
    if (names.includes('echo_respond')) {
      if (tail.role === 'tool' && prior === 'delegation_request') {
        return reply('我去核对开放时间和最晚入场时间。你可以接着聊。');
      }
      if (origin.includes('以下是任务执行结果')) {
        const match = origin.replaceAll('\\', '').match(/"taskId":"([\w-]+)","attempt":(\d+)/);
        assert(match, 'Missing handoff identity');
        const taskId = match[1],
          attempt = Number(match[2]);
        if (tail.role === 'tool' && prior === 'delegation_review') {
          if (attempt === 1) {
            corrections++;
            return tool('delegation_resume', {
              requestId: 'adjust-' + taskId,
              taskId,
              text: '请读取 hours.txt，补上停止入场时间。',
            });
          }
          accepted++;
          return reply(
            '核对过了：周末 10:00 开馆，17:30 停止入场，18:00 闭馆。下午去的话，建议 17:00 前到。',
          );
        }
        if (tail.role === 'tool') throw Error('Unexpected call during handoff: ' + prior);
        return tool('delegation_review', {
          taskId,
          attempt,
          decision: attempt === 1 ? 'needs-work' : 'accepted',
          text: attempt === 1 ? '只给了闭馆时间，缺少入场截止时间。' : '已核对开放公告中的两个时间。',
        });
      }
      if (/核对|查一下|查时间|委派/.test(body)) {
        started++;
        return tool('delegation_request', {
          requestId: 'probe-' + randomUUID(),
          goal: '核对周末展馆开放时间',
          acceptance: '查清闭馆时间和停止入场时间，提供公告依据。',
          execution: { projectDirectory: workspace },
        });
      }
      return reply(
        started
          ? '在呢。任务还在后台时也可以和我聊。'
          : '这是独立演示。发「核对展馆时间」，我会让工作会话先查，再补查遗漏的部分。',
      );
    }
    if (names.includes('read')) {
      if (tail.role === 'tool') {
        assert(body.includes('17:30'), 'Missing evidence');
        return emit({ content: '来源：hours.txt。周末 10:00 开馆，17:30 停止入场，18:00 闭馆。' });
      }
      if (origin.includes('hours.txt')) return tool('read', { path: 'hours.txt' });
      await wait(preview ? 7000 : 950);
      return emit({ content: '周末 18:00 闭馆，未核对停止入场时间。' });
    }
    return emit({ content: '演示资料' });
  } catch (e) {
    errors.push(String(e).slice(0, 200));
    res.writeHead(400);
    res.end('{"error":{"message":"invalid test case"}}');
  }
});
const port = await listenBrowserHttp(server);
let app = await Application.create({
  runtime,
  project,
  plugins: ['persona', 'delegation', 'approvals', 'notifications'],
});
const open = async () => {
  app.clock.pause();
  seedProfile(
    app,
    profileSchema.parse({
      id: 'demo',
      kind: 'api',
      name: '本机演示',
      model: 'demo',
      reasoningStyle: 'none',
      endpoint: 'http://127.0.0.1:' + port + '/v1',
    }),
  );
  seedRoutes(app, { chat: 'demo' });
};
const setup = async () => {
  await open();
  const image = await readFile(
    join(project, 'apps/workbench/public/assets/starter-characters/aria/portrait.webp'),
  );
  const role = await app.registry.call(
    'persona.character.commit',
    {
      requestId: 'example-role',
      draft: {
        persona: {
          id: 'aria',
          name: 'Aria',
          prompt: 'You are a synthetic local demo.',
          portrait: 'data:image/webp;base64,' + image.toString('base64'),
        },
        features: ['delegation'],
        profileId: 'demo',
        independentToolGrants: true,
        toolPermissions: ['delegation.read', 'delegation.write'],
        permissions: { pi: { tools: 'read', echoTools: 'granted' } },
        configurations: {
          delegation: {
            authorizationVersion: 3,
            autonomous: true,
            reportOnCompletion: true,
            workspaces: [{ path: workspace, write: false }],
            toolPermissions: [],
            approvals: 'deny',
          },
        },
      },
    },
    internal,
  );
  return role.mainConversationId as string;
};
const close = async () => {
  await app.close();
  server.closeAllConnections();
  server.close();
};
const main = await setup();
const chat = (text: string, requestId = randomUUID() as string) =>
  app.router.send({ conversationId: main, text, requestId });
const runDemo = async () => {
  await chat('你好');
  const initial = await chat('请核对展馆时间', 'probe-request');
  assert.equal(initial.state, 'succeeded', initial.error || errors.join(','));
  const other = await chat('你还在吗？');
  assert.equal(other.state, 'succeeded');
  for (let i = 0; i < 160 && !accepted && !errors.length; i++) await wait(80);
  if (errors.length) throw Error(errors.join(','));
  const [job] = app.store.documents<any>('delegated-tasks');
  assert.equal(job?.attempt, 2, JSON.stringify({ state: job?.state, err: job?.error, calls: [...calls] }));
  assert.equal(job.acceptanceStatus, 'accepted');
  assert.equal(corrections, 1);
  for (let i = 0; i < 100 && app.router.isBusy(main); i++) await wait(25);
  const replies = () =>
    app.store.allMessages(main).filter((x) => x.role === 'assistant' && x.source === 'handoff');
  assert.equal(replies().length, 1);
  assert(replies()[0].text.includes('17:30'));
  assert.equal(calls.get('read'), 1);
  assert.equal(calls.get('delegation_request'), 1);
  assert.equal(calls.get('delegation_review'), 2);
  assert.equal(calls.get('delegation_resume'), 1);
  assert.equal(app.router.interactions.list(main).length, 0);
  assert(
    app.store.allMessages(main).find((m) => m.role === 'assistant' && m.runId === other.id)!.seq <
      replies()[0].seq,
  );
  const total = app.store.allMessages(main).length;
  await app.close();
  app = await Application.create({ runtime, project });
  await open();
  assert.equal(app.store.allMessages(main).length, total);
  assert.equal((await chat('请核对展馆时间', 'probe-request')).id, initial.id);
  assert.equal((await chat('继续聊天')).state, 'succeeded');
  assert.equal(replies().length, 1);
  assert.equal(calls.get('delegation_request'), 1);
  console.log(
    'Durable companion: background work, concurrent chat, bounded rework, file evidence, one report and reopen passed.',
  );
};
try {
  if (!preview) await runDemo();
  else {
    await chat('请介绍一下这个预览。');
    const original = app.registry.call.bind(app.registry);
    const allowed =
      /^(?:system\.(?:bootstrap|status)|frontend\.(?:overview|badges|read)|conversations\.(?:messages|steer|send|enqueue|inputs|cancel|interactions|answer|references|toolCatalog)|work\.(?:list|contextOptions)|delegation\.(?:list|cancel|history)|automation\.(?:types|instances|history|catalog)|inference\.options|profiles\.reasoning|notifications\.(?:list|read)|approvals\.(?:list|get|decide)|persona\.character\.(?:read|catalog)|executions?\.(?:list|get)|runs\.(?:list|get|items))$/;
    app.registry.call = async (name, input, caller, signal) => {
      if (caller.kind === 'ui' && !allowed.test(name)) throw Error('独立演示仅开放伙伴聊天与任务查询。');
      const response = await original(name, input, caller, signal);
      return response;
    };
    const http = await serve(app, { webRoot: join(resolve(preview), 'web') });
    const link = 'http://127.0.0.1:' + http.port + '/?persona=aria#token=' + encodeURIComponent(http.token);
    await writeFile(
      join(resolve(preview), '打开预览.html'),
      '<!doctype html><meta charset="utf-8"><title>Echo Companion · 独立预览</title><script>location.replace(' +
        JSON.stringify(link) +
        ')</script>',
    );
    console.log('Isolated preview ready.');
    await wait(8 * 3600000);
    await http.close();
  }
} finally {
  await close();
}
