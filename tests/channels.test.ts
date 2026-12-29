import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { setup, conversation, FakeBackend, until, submitFixtureReplies } from './helpers.ts';
import { internal } from '../packages/kernel/registry.ts';
import { QqFailure, qqAttempt, networkFailure } from '../plugins/qq/retry.ts';
import { qqTextParts } from '../plugins/qq/text-parts.ts';
import { replyPartGaps } from '../packages/contracts/reply-pacing.ts';
import{QqGateway}from'../plugins/qq/gateway.ts';

test('conversational pacing grows with readable length and stays within the batch budget', () => {
  for (const [surface, lower, upper] of [['chat', 800, 1400], ['qq', 1000, 1800]] as const) {
    assert.deepEqual(replyPartGaps(['First'], surface), []);
    const [short] = replyPartGaps(['First', '好'], surface);
    const [long] = replyPartGaps(['First', '长'.repeat(90)], surface);
    assert(short >= lower && short < long);
    assert.equal(long, upper);
    assert.equal(replyPartGaps(['First', '长'.repeat(90), '长'.repeat(90)], surface).reduce((a, b) => a + b), 2600);
  }
});

test('QQ splits plain paragraphs within the reply budget and keeps structured text together', () => {
  const plain = 'First\r\n\r\nSecond\r\n\r\nThird\r\n\r\nFourth';
  assert.deepEqual(qqTextParts(plain, 5, false), ['First', 'Second', 'Third\n\nFourth']);
  assert.deepEqual(qqTextParts(plain, 3, true), ['First', 'Second\n\nThird\n\nFourth']);
  assert.deepEqual(qqTextParts(plain, 2, true), [plain]);
  assert.deepEqual(qqTextParts(plain, 5, false, 'combined'), [plain]);
  for (const structured of [
    'Summary\n\n- First\n- Second',
    'Summary\n\n```ts\nlet x = 1;\n```',
    'Summary\r\n\r\n---\r\n\r\nDetails',
  ]) assert.deepEqual(qqTextParts(structured, 5, false), [structured]);
  assert.deepEqual(qqTextParts('🎉'.repeat(1501), 5, false), ['🎉'.repeat(1500), '🎉']);
  assert.deepEqual(qqTextParts('🎉'.repeat(1501), 5, false, 'combined'), ['🎉'.repeat(1500), '🎉']);
});

test('QQ network retry is bounded and retains uncertainty from an earlier attempt', async () => {
  let calls = 0,
    waits = 0;
  const signal = new AbortController().signal;
  await assert.rejects(
    qqAttempt(
      async () => {
        calls++;
        throw calls === 1
          ? new QqFailure('RESET', true, true)
          : new QqFailure('REFUSED', true, false);
      },
      signal,
      async (ms) => {
        assert.equal(ms, 2500);
        waits++;
      },
    ),
    (e) => e instanceof QqFailure && e.uncertain,
  );
  assert.equal(calls, 2);
  assert.equal(waits, 1);
  calls = 0;
  await assert.rejects(
    qqAttempt(
      async () => {
        calls++;
        throw new QqFailure('HTTP_503', false, true);
      },
      signal,
      async () => {
        throw Error('Must not retry HTTP');
      },
    ),
  );
  assert.equal(calls, 1);
  assert.equal(networkFailure({ cause: { code: 'CERT_HAS_EXPIRED' } }).retryable, false);
  assert.equal(networkFailure({ cause: { code: 'ETIMEDOUT' } }).uncertain, true);
});
test('a silent QQ heartbeat link is terminated and resumed, and abort releases its timers',async()=>{
 const server=createServer();await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const ws=new WebSocketServer({server});let connections=0,timeouts=0;const life=new AbortController();
 ws.on('connection',s=>{connections++;s.send(JSON.stringify({op:10,d:{heartbeat_interval:100}}));s.on('message',data=>{const p=JSON.parse(String(data));if(p.op===2)s.send(JSON.stringify({op:0,t:'READY',s:1,d:{session_id:'session'}}));if(p.op===6)s.send(JSON.stringify({op:0,t:'RESUMED',s:2,d:{}}));/* Deliberately no heartbeat ACK. */});});
 const gateway=new QqGateway({signal:life.signal,appId:'fixture',token:async()=> 'fixture',clearToken:()=>{},url:async()=>`ws://127.0.0.1:${(server.address()as any).port}`,ready:()=>{},disconnected:()=>{},error:e=>{if(e.message==='QQ_HEARTBEAT_ACK_TIMEOUT')timeouts++;},message:async()=>{}});const running=gateway.start();
 try{await until(()=>connections>=2,4000);assert(timeouts>=1);}finally{life.abort();await running;for(const s of ws.clients)s.terminate();await new Promise<void>(r=>ws.close(()=>r()));await new Promise<void>(r=>server.close(()=>r()));}
});

test('channel-origin input generates once, returns only to its source, and never approves an action', async (t) => {
  const app = await setup(t);
  await app.plugins.enable('channels');
  const c = conversation(app),
    fake = new FakeBackend();
  app.router.backends.set('api', fake);
  let presented = 0;
  let scope: any;
  app.plugins.add({
    manifest: {
      id: 'chat-test',
      name: 'Chat Test',
      description: 'Synthetic channel',
      version: '0.2.0',
      dependencies: [],
      permissions: ['channels.adapter', 'channels.receive'],
      settings: [],
      views: [],
    },
    activate: (ctx) => {
      scope = ctx.registry;
      ctx.capabilities.provide('channels.send@1', 'chat-test.channel', 'Synthetic', () => {
        presented++;
        return { state: 'delivered' };
      });
    },
  });
  await app.plugins.enable('chat-test');
  await app.registry.call(
    'channels.bind',
    { adapter: 'chat-test.channel', peer: 'owner', conversationId: c.id },
    internal,
  );
  await app.plugins.enable('avatar');
  const binding = app.channels.bindings()[0];
  app.store.put('channel-bindings', binding.id, { ...binding, alsoBubble:true });
  const adapters = (await app.registry.call('channels.list', {}, internal)).adapters;
  assert(!adapters.some((a: any) => a.id === 'avatar.bubble'));
  await assert.rejects(app.registry.call('channels.bind', {adapter:'avatar.bubble',peer:'local',conversationId:c.id},internal), /外部消息渠道/);
  const input = {
    adapter: 'chat-test.channel',
    peer: 'owner',
    remoteMessageId: 'remote-one',
    text: 'Hello from a channel',
      sentAt: '2026-11-11T11:45:21Z',
      sender: 'Fixture user',
  };
  await Promise.all([
    scope.call('channels.receive', input, internal),
    scope.call('channels.receive', input, internal),
  ]);
  await until(() => presented === 1);
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(fake.calls[0].replyTargets, ['channels.binding.' + binding.id]);
    assert.equal(fake.calls[0].messages.at(-1)?.messageContext?.channel, 'Synthetic');
    assert.equal(fake.calls[0].messages.at(-1)?.messageContext?.sender, 'Fixture user');
    assert.equal(fake.calls[0].messages.at(-1)?.messageContext?.time, input.sentAt);
  assert.equal(app.store.allMessages(c.id).filter((m) => m.role === 'user').length, 1);
  await app.router.send({ conversationId: c.id, requestId: 'web-input', text: 'Hello from web' });
  assert.equal(presented, 1);
  await app.router.send({
    conversationId: c.id,
    requestId: 'observe-input',
    source: 'observation',
    text: 'A synthetic observation',
  });
  assert.equal(presented, 1);
  await assert.rejects(
    app.registry.call(
      'channels.bind',
      { adapter: 'chat-test.channel', peer: 'owner', conversationId: c.id },
      internal,
    ),
    /already/,
  );
  await assert.rejects(app.registry.call('channels.receive', input, internal), /impersonate/);
});

test('saved channel selections survive a disabled binding without following a replacement contact', async t => {
  const app = await setup(t);
  await app.plugins.enable('channels');
  const c = conversation(app);
  const sent: string[] = [];
  app.capabilities.provide({id:'fixture',permissions:new Set(['channels.adapter']),signal:new AbortController().signal},
    'channels.send@1','fixture.chat','Fixture', input => { sent.push(input.peer); return {state:'delivered'}; });
  const recipient = {id:'test-binding', adapter:'fixture.chat', peer:'first', conversationId:c.id};
  const bind = (enabled: boolean, peer = recipient.peer) => app.registry.call('channels.bind', {...recipient, peer, enabled}, internal);
  await bind(false);
  const selected = 'channels.binding.' + recipient.id;
  const capture = () => app.deliveries.plan(c.id,'automation',[selected]);
  const plan = await capture();
  assert.equal(plan.targets[0].ready,false);
  await bind(true);
  const publish = (id: string, plan: Awaited<ReturnType<typeof capture>>) =>
    app.deliveries.publish({id, personaId:c.personaId, conversationId:c.id, text:'Fixture', plan});
  await publish('restored',plan);
  assert.deepEqual(sent,['first']);
  await bind(true,'second');
  await publish('after-rebind',plan);
  assert.equal((await capture()).targets[0].ready,false);
  assert.equal(app.deliveries.rows('after-rebind')[0].state,'skipped');
  assert.deepEqual(sent,['first']);
});

test('official QQ gateway handles a synthetic C2C message and confirmed segments are never replayed', async (t) => {
  const app = await setup(t);
  let socket: WebSocket | undefined,
    ready = false,
    postCount = 0,
    failSecond = true,
    failImage = true,
    uploads = 0;
  const sent: { msg_seq: number; msg_id: string; content?: string; msg_type: number; media?: { file_info: string } }[] = [];
  const sentAt: number[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/app/getAppAccessToken') {
      res.end(JSON.stringify({ access_token: 'fixture-token', expires_in: 7200 }));
      return;
    }
    if (req.url === '/gateway') {
      res.end(
        JSON.stringify({ url: `ws://127.0.0.1:${(server.address() as any).port}/gateway-ws` }),
      );
      return;
    }
    if (req.url?.endsWith('/files')) {
      uploads++;
      assert.equal(body.srv_send_msg, false);
      assert.equal(body.file_type, 1);
      assert(Buffer.from(body.file_data, 'base64').subarray(1, 4).equals(Buffer.from('PNG')));
      res.end(JSON.stringify({ file_info: 'fixture-image', ttl: 120 }));
      return;
    }
    if (req.url?.endsWith('/messages')) {
      postCount++;
      sent.push(body);
      sentAt.push(performance.now());
      if (body.content?.startsWith('B') && failSecond) {
        failSecond = false;
        res.statusCode = 400;
        res.end('{"code":400}');
      } else if (body.msg_type === 7 && failImage) {
        failImage = false;
        res.statusCode = 400;
        res.end('{"code":400}');
      } else {
        res.setHeader('x-tps-trace-id', 'fixture-trace');
        res.end(JSON.stringify({ id: 'fixture-message-' + postCount }));
      }
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const ws = new WebSocketServer({ server });
  ws.on('connection', (client) => {
    socket = client;
    client.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 1000 } }));
    client.on('message', (bytes) => {
      const p = JSON.parse(String(bytes));
      if (p.op === 2)
        client.send(
          JSON.stringify({
            op: 0,
            t: 'READY',
            s: 1,
            d: { session_id: 'fixture-session', user: { id: 'bot' } },
          }),
        );
      if (p.op === 1) client.send(JSON.stringify({ op: 11, d: null }));
    });
  });
  t.after(async () => {
    for (const s of ws.clients) s.terminate();
    await new Promise<void>((r) => ws.close(() => r()));
    await new Promise<void>((r) => server.close(() => r()));
  });
  await app.plugins.enable('qq');
  await app.plugins.enable('chatstick');
  const sharp = (await import('sharp')).default;
  const fixture = await sharp({create:{width:32,height:32,channels:4,background:'#6688cc'}}).png().toBuffer();
  await app.registry.call('chatstick.save', {
    personaId: 'companion', key: 'here', label: 'Fixture sticker', meaning: 'A casual greeting',
    data: fixture.toString('base64'),
  }, internal);
  await app.secrets.set('qq-fixture', 'fixture-secret');
  app.events.subscribe((e) => {
    if (e.type === 'qq.updated' && e.data.state === 'ready') ready = true;
  });
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  await app.registry.call(
    'settings.save',
    {
      pluginId: 'qq',
      value: {
        enabled: true,
        appId: 'fixture-app',
        secretRef: 'qq-fixture',
        apiBase: base,
        tokenBase: base,
      },
    },
    internal,
  );
  try {
    await until(() => ready, 10000);
  } catch {
    throw Error(
      'Gateway not ready: ' + JSON.stringify(await app.registry.call('qq.status', {}, internal)),
    );
  }
  const c = conversation(app, { injection: true }),
    fake = new FakeBackend();
  const persona = app.store.document<any>('personas', c.personaId)!;
  app.store.put('personas', persona.id, { ...persona, expression: {
    external: 'Fixture mobile prose', bubble: 'Fixture bubble prose',
  } });
  fake.responder = async (request) => {
    request.respond!({ targetId: request.replyTargets![0], phase: 'final', messages: ['A short greeting.\n[ECHO_STICKER:here]', 'Back to you!'] });
    return { text: '' };
  };
  app.router.backends.set('api', fake);
  const binding = await app.registry.call(
    'channels.bind',
    { adapter: 'qq.bot', peer: 'c2c:fixture-user', conversationId: c.id },
    internal,
  );
  const destination = 'channels.binding.' + binding.id;
  const beforeName=await app.deliveries.plan(c.id,'review',[destination]);
  assert.equal(beforeName.targets[0].label,'QQ 私聊');
  const renamed=await app.registry.call('channels.bind',{...binding,alias:'手机'},internal);
  const proactive = await app.deliveries.plan(c.id,'review',[destination]);
  assert.equal(proactive.targets[0].label,'QQ · 手机');
  assert.equal(proactive.targets[0].revision,beforeName.targets[0].revision);
  assert.equal(renamed.peer,binding.peer);
  assert.equal(renamed.id,binding.id);
  assert.equal(renamed.recipientKey,binding.recipientKey);
  assert.equal(proactive.targets[0].ready,false);
  assert.match(proactive.targets[0].issue!, /仅允许回复/);
  const replyPlan = await app.deliveries.plan(c.id,'human',[destination],{replyTo:'fixture-incoming'});
  assert.equal(replyPlan.targets[0].ready,true);
  assert.equal(postCount,0);
  socket!.send(
    JSON.stringify({
      op: 0,
      t: 'C2C_MESSAGE_CREATE',
      s: 2,
      d: {
        id: 'inbound-one',
        timestamp: new Date().toISOString(),
        content: 'Synthetic question',
        author: { id: 'fixture-user', user_openid: 'fixture-user' },
      },
    }),
  );
  await until(
    () =>
      app.deliveries.rows().some((r) => r.targetId === 'channels.binding.' + binding.id && r.state === 'failed'),
    10000,
  );
  const row = app.deliveries.rows().find((r) => r.targetId === 'channels.binding.' + binding.id)!;
  assert.equal(app.store.documents('channel-outbound').length, 0);
  assert.equal(fake.calls.length, 1);
  const guidance = fake.calls[0].messages.find((message) => message.context === 'turn')!.text;
  assert.match(guidance, /本轮通过消息渠道回复/);
  assert.match(guidance, /Fixture mobile prose/);
  assert.doesNotMatch(guidance, /Fixture bubble prose/);
  assert(fake.calls[0].messages.some((message) => message.text.includes('"key":"here"')));
  assert.equal(fake.calls[0].messages.at(-1)!.text, 'Synthetic question');
  assert.equal(app.store.allMessages(c.id).find((message) => message.role === 'user')?.text, 'Synthetic question');
  assert.equal(postCount, 2);
  assert.deepEqual(sent.map((part) => part.content), ['A short greeting.', 'Back to you!']);
  assert(sentAt[1] - sentAt[0] >= 950, 'Separate text replies receive the conversational interval');
  assert.deepEqual(
    sent.map((s) => s.msg_seq),
    [1, 2],
  );
  assert(sent.every((s) => s.msg_id === 'inbound-one'));
  await app.registry.call('channels.bind', { ...binding, textMode: 'combined' }, internal);
  await app.plugins.disable('chatstick');
  await app.registry.call('outputs.retry', { id: row.id, confirmed: true }, internal);
  assert.equal(postCount, 4);
  await app.registry.call('outputs.retry', { id: row.id, confirmed: true }, internal);
  assert.equal(postCount, 5);
  assert.deepEqual(
    sent.map((s) => s.msg_seq),
    [1, 2, 2, 3, 3],
  );
  assert.equal(sent.filter((s) => s.content?.startsWith('A')).length, 1);
  assert.equal(uploads, 1);
  assert(sent.slice(-2).every((s) => s.media?.file_info === 'fixture-image' && s.msg_id === 'inbound-one'));
  const reply = app.store.allMessages(c.id).find((message) => message.role === 'assistant');
  assert(reply?.meta.image);
  assert.doesNotMatch(reply.text, /ECHO_STICKER/);
  const complete = app.store.document<any>('output-deliveries', row.id);
  assert.equal(complete?.state, 'delivered');
  assert.equal(complete?.receipt.parts[0].traceId, 'fixture-trace');
  fake.responder = (request) => submitFixtureReplies(request, 'This was said only in the desktop bubble.');
  await app.router.send({ requestId: 'bubble-only', conversationId: c.id, text: 'Say it here', bubble: true });
  assert.equal(postCount, 5);
  fake.responder = (request) => submitFixtureReplies(request, 'Hello again.\n\nTwo paragraphs, one message.');
  socket!.send(JSON.stringify({ op: 0, t: 'C2C_MESSAGE_CREATE', s: 3, d: {
    id: 'inbound-two', timestamp: new Date().toISOString(), content: 'Synthetic follow-up',
    author: { id: 'fixture-user', user_openid: 'fixture-user' },
  } }));
  await until(() => app.deliveries.rows()
    .some((delivery) => delivery.id !== row.id && delivery.state === 'delivered'), 10000);
  assert.equal(postCount, 6);
  assert(fake.calls.at(-1)?.messages.some((message) => message.text.includes('only in the desktop bubble')));
  assert.deepEqual(sent.at(-1), {
    content: 'Hello again.\n\nTwo paragraphs, one message.', msg_type: 0, msg_id: 'inbound-two', msg_seq: 1,
  });
  await app.plugins.enable('chatstick');
  await app.registry.call('channels.bind', { ...binding, textMode: 'auto' }, internal);
  fake.responder = async (request) => {
    assert(request.replyImageKeys?.includes('chatstick:here'));
    request.respond!({ targetId: destination, phase: 'final', messages: ['First', 'Second', 'Third'], imageKey: 'chatstick:here' });
    return { text: '' };
  };
  socket!.send(JSON.stringify({ op: 0, t: 'C2C_MESSAGE_CREATE', s: 4, d: {
    id: 'inbound-three', timestamp: new Date().toISOString(), content: 'Synthetic three-part reply',
    author: { id: 'fixture-user', user_openid: 'fixture-user' },
  } }));
  await until(() => sent.some(part => part.msg_id === 'inbound-three' && part.media?.file_info === 'fixture-image'), 10000);
  assert.deepEqual(sent.filter(part => part.msg_id === 'inbound-three').map(part => [part.msg_seq, part.content ?? part.media?.file_info]),
    [[1, 'First'], [2, 'Second'], [3, 'Third'], [4, 'fixture-image']]);
  await app.plugins.disable('qq');
  assert(app.plugins.active.has('channels'));
  assert.equal(
    (await app.registry.call('channels.list', {}, internal)).adapters.some(
      (a: any) => a.id === 'qq.bot',
    ),
    false,
  );
});
