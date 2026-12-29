import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setup } from './helpers.ts';
import { internal } from '../packages/kernel/registry.ts';
import {modelLocation} from '../apps/workbench/src/model-location.ts';
import { initialWorkbenchLocation, navigationSections } from '../apps/workbench/src/navigation.ts';
import { createServer } from 'node:http';
import { listenBrowserHttp } from '../packages/kernel/http-listener.ts';

test('use the actual consumer for shared connections without confusing worker and model ownership',()=>{
 const data={inference:{defaults:{},tasks:[{id:'watch.vision',owner:'watch'}]},plugins:[{id:'watch'}],routes:{'watch.vision':'visual'}};
 const connection={id:'service'},adapter={owner:'core',family:'api'};
 const visual={id:'visual',catalogOwner:'watch',generation:{enabled:true}},general={generation:{enabled:true},id:'chat',embedding:{enabled:true}};
 const location=(m:any)=>modelLocation(data,undefined,connection,adapter,m);
 assert.equal(location(general).area,'application');
 assert.equal(location(visual).area,'plugins');
 data.routes['watch.vision']='chat';
 assert.equal(location(visual).area,'plugins');
 assert.deepEqual(location(general),{area:'application',shared:true,owners:['watch']});
 data.routes['watch.vision']='visual';
 assert.equal(modelLocation(data,undefined,connection,{...adapter,workerOnly:true},visual).area,'workers');
 Object.assign(data.inference.defaults,{example:{main:'visual'}});
 assert.deepEqual(location(visual),{area:'application',shared:true,owners:['watch']});
});

test('maintenance and extension settings own the resource, client and plugin views', () => {
  const sections = navigationSections();
  assert(!sections.some((s) => s.id === 'connections'));
  for(const [id,label] of [['resources','应用模型'],['workers','工作端']]){
    assert.equal(sections.find(section=>section.id===id)?.text,label);
    assert.equal(initialWorkbenchLocation('?window=settings&page='+id).page,id);
  }
  assert(sections.find(s=>s.id==='plugins')?.views.some(v=>v.id==='plugin-models'));
  assert.equal(initialWorkbenchLocation('?window=settings&page=plugin-models').scope,'settings');
  assert(!sections.find((s) => s.id === 'plugins')?.views.some((v) => v.id === 'mcp-clients'));
  assert.equal(initialWorkbenchLocation('?window=settings&page=executors').page, 'workers');
});

test('registering a model is separate from choosing it, resuming a draft and rotating a shared key', async (t) => {
  const app = await setup(t);
  const call = (name: string, v: object = {}) => app.registry.call(name, v, internal);
  const routes = app.store.get('routes', {}),
    original = app.router.profile('test');
  const records = new Map<string, string>();
  t.mock.method(app.secrets, 'set', async (ref: string, secret: string) => {
    records.set(ref, secret);
  });
  t.mock.method(app.secrets, 'identity', (ref: string) => (records.has(ref) ? 'stored' : ''));
  const input = {
    requestId: randomUUID(),
    purpose: 'generation',
    model: 'isolated-language',
    source: {
      type: 'api',
      setup: { provider: 'custom', endpoint: 'http://127.0.0.1:1/v1', secret: 'local-fixture-key' },
    },
  };
  const first = await call('models.connect', input);
  assert.equal((await call('models.connect', input)).id, first.id);
  const profile = app.router.profile(first.id),
    id = profile.connectionId;
  const reuse = {
    requestId: randomUUID(),
    purpose: 'generation',
    model: 'isolated-image',
    vision: true,
    source: { type: 'reuse', id },
  };
  const second = await call('models.connect', reuse);
  assert.equal(app.router.profile(second.id).vision, true);
  assert.equal(app.router.profile(second.id).apiKeyRef, profile.apiKeyRef);
  const snap = await call('inference.usage');
  const change = {
    id,
    secret: 'updated-fixture-key',
    revision: snap.connections.find((row: any) => row.id === id).revision,
  };
  assert(!JSON.stringify(snap).includes('local-fixture-key'));
  await assert.rejects(
    app.registry.call('connections.rotateKey', change, {
      kind: 'agent',
      permissions: new Set(['*']),
    }),
  );
  await call('connections.rotateKey', change);
  assert.equal(records.get(app.router.profile(first.id).apiKeyRef), change.secret);
  assert.equal(app.router.profile(second.id).apiKeyRef, app.router.profile(first.id).apiKeyRef);
  await assert.rejects(call('connections.rotateKey', change), /变化/);
  assert.deepEqual(app.router.profile('test'), original);
  assert.deepEqual(app.store.get('routes', {}), routes);
});

test('failed sample validation creates no service, credential or assignment and image tests never require tools', async (t) => {
  const app = await setup(t);
  const initial = app.router.inference.connections(),
    models = app.router.inference.models();
  let requests = 0;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    assert(!JSON.parse(raw).tools?.length);
    assert(raw.includes('image/png'));
    requests++;
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end('{"error":{"message":"fixture"}}');
  });
  await listenBrowserHttp(server);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const input = {
    requestId: randomUUID(),
    purpose: 'generation',
    vision: true,
    probe: 'image',
    model: 'bad-test',
    source: {
      type: 'api',
      setup: {
        provider: 'custom',
        endpoint: 'http://127.0.0.1:' + (server.address() as any).port + '/v1',
        secret: 'fixture-key',
      },
    },
  };
  const spy = t.mock.method(app.secrets, 'set');
  await assert.rejects(app.registry.call('models.connect', input, internal), /HTTP 400/);
  assert.equal(spy.mock.callCount(), 0);
  assert.equal(requests, 1);
  assert.deepEqual(app.router.inference.connections(), initial);
  assert.deepEqual(app.router.inference.models(), models);
});

test('index generation, pipeline and inactive automation references still prevent deletion after plugin unload', async (t) => {
  const app = await setup(t, ['persona', 'knowledge', 'embeddings']);
  const call = (name: string, v: object = {}) => app.registry.call(name, v, internal);
  const { id } = await call('models.connect', {
    requestId: randomUUID(),
    purpose: 'embedding',
    model: 'test-index',
    source: { type: 'reuse', id: app.router.profile('test').connectionId },
  });
  const snapshot = { doc: { space: 'fixture', modelId: id, policy: { modelId: id } } };
  app.store.set('semantic.active-generations', snapshot);
  await assert.rejects(call('profiles.delete', { id }), /仍被/);
  assert.equal((await call('inference.usage')).models[id].length, 1);
  assert.deepEqual(app.store.get('semantic.active-generations', {}), snapshot);
  app.store.set('semantic.active-generations', {});
  app.store.set('knowledge.pipeline', { modelId: id });
  await assert.rejects(call('profiles.delete', { id }), /仍被/);
  app.store.set('knowledge.pipeline', { modelId: '' });
  app.store.put('agent-automations', 'off', {
    id: 'off',
    enabled: false,
    execution: { profileId: id },
  });
  await assert.rejects(call('profiles.delete', { id }), /仍被/);
  app.store.remove('agent-automations', 'off');
  app.store.set('fixture.config',{userNote:id});
  assert.equal((await call('profiles.delete', { id })).deleted, true);
});

test('completed worker history is private and does not pin a model; explicit candidate removal is atomic', async t => {
  const app=await setup(t,[]);
  const {store}=app;
  const id='optional-worker',personaId='sample',cid='sample-worker';
  const profile=app.router.inference.models().find(m=>m.id==='test')!;
  await app.router.inference.saveModel({...profile,id,embedding:{enabled:false,inputs:['text']},model:'sample-worker'});
  const invoke=(op:string,input:object)=>app.registry.call(op,input,internal);
  const policy={selectionMode:'fixed',fixedProfileId:'test',allowedProfileIds:[id,'test']};
  store.put('character-settings.delegation',personaId,policy);
  store.put('personas',personaId,{id:personaId,name:'Sample'});
  const job={id:'d',profileId:id,personaId,state:'completed',lifetime:'once',acceptanceStatus:'accepted',workerConversationId:cid};
  store.put('delegated-tasks','d',job);
  store.saveConversation({id:cid,personaId,title:'never expose this command',kind:'worker',createdAt:new Date().toISOString(),injection:true,review:false});
  store.saveBinding({conversationId:cid,profileId:id,state:'active',epoch:1});
  store.put('work-sessions','d',{id:'d',state:'idle',conversationId:cid,origin:{type:'delegation',id:'d'}});
  const removal={id,removeFrom:[personaId]};
  const refs=await invoke('inference.references',{id});
  assert.deepEqual(refs,[{kind:'candidate',id:personaId,label:'Sample'}]);
  await assert.rejects(invoke('profiles.delete',{id}),/候选/);
  for(const changes of [{state:'unknown'},{state:'running'},{lifetime:'continuous'},{acceptanceStatus:'pending'},{state:'queued',workerConversationId:'new'}]){
    store.put('delegated-tasks','d',{...job,...changes});
    await assert.rejects(invoke('profiles.delete',removal),/仍被/);
  }
  store.put('delegated-tasks','d',job);
  store.put('character-settings.delegation',personaId,{...policy,fixedProfileId:id});
  await assert.rejects(invoke('profiles.delete',removal),/仍被/);
  assert.equal(store.binding(cid)?.profileId,id);
  store.put('character-settings.delegation',personaId,policy);
  await invoke('profiles.delete',removal);
  assert.equal(store.binding(cid),undefined);
  assert(store.conversation(cid));
  assert.deepEqual(store.document('delegated-tasks','d'),job);
  assert.deepEqual(store.document('character-settings.delegation',personaId),{...policy,allowedProfileIds:['test']});
  assert(!store.document('profiles',id));
});
