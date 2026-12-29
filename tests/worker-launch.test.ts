import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { Application } from '../apps/server/application.ts';
import { internal } from '../packages/kernel/registry.ts';
import { conversationPermissions } from '../packages/contracts/interaction.ts';
import { adoptAntigravity } from '../plugins/worker-agy/index.ts';
import { project, temporary, setup, conversation } from './helpers.ts';

const ui = { ...internal, kind: 'ui' as const };

test('bare imports remain unconfigured; connecting once covers two unattended turns and changing the command invalidates that choice', async (t) => {
  const app = await setup(t, ['worker-acp', 'worker-agy', 'worker-dsh', 'worker-codex']);
  const call = (name: string, input: unknown) => app.registry.call(name, input, ui);
  for (const kind of ['acp', 'agy', 'codex', 'dsh']) {
    const id = 'example-' + kind;
    const config = { command: process.execPath };
    const connection = await call('connections.save', {
      id,
      name: 'Fixture',
      adapterId: 'worker-' + kind + '.provider',
      deployment: 'harness',
      config,
    });
    const model = await call('profiles.save', {
      id,
      connectionId: id,
      name: 'Demo',
      model: 'default',
    });
    const info = await call('workers.launchInfo', { id });
    assert.equal(info.mode, 'unconfigured');
    const input = { id, trust: true, revision: info.revision };
    await assert.rejects(
      app.registry.call('workers.launchTrust', input, { ...internal, kind: 'cli' }),
    );
    let prompts = 0;
    const check = () =>
      app.workerLaunches.authorize({
        requestId: 'test',
        profile: app.router.profile(id),
        messages: [],
        signal: AbortSignal.timeout(3000),
        onInteraction: async () => {
          prompts++;
          return { decision: 'allow' };
        },
      });
    const launch=await call('workers.previewLaunch',connection);
    await call('connections.save',{...connection,launch:{automatic:true,revision:launch.revision}});
    await check();
    assert.equal((await call('workers.launchInfo',{id})).mode,'trusted');
    await call('profiles.save', { ...model, model: 'another-model', reasoning: 'high' });
    await check();
    assert.equal(prompts, 0);
    await call('connections.save', {
      ...connection,
      config: { ...connection.config, cwd: await temporary(t) },
    });
    await assert.rejects(call('workers.launchTrust', input), /已改变/);
    await check();
    assert.equal(prompts, 1);
    assert.equal((await call('workers.launchInfo',{id})).mode,'changed');
    await assert.rejects(call('connections.test',{id}),/已改变/);
    await assert.rejects(app.registry.call('connections.models',{id,refresh:true},{...internal,kind:'cli'}),/工作端设置/);
    assert.notEqual((await call('workers.launchInfo', { id })).mode, 'trusted');
  }
});

test('local setup only adopts a previously used and verified preset once, and respects manual choices and restored profiles', async t=>{
  for(const scenario of ['local','restore','adoptedAfterRestore','manual','revoked']){
    const app=await setup(t,['worker-acp']);
    const chat=conversation(app);
    app.workerLaunches.attach('acp',undefined,p=>p.args.length===0);
    for(const id of ['used','unused','custom']){
      await app.router.inference.saveConnection({id,name:id,adapterId:'worker-acp.provider',deployment:'harness',
        config:{command:process.execPath,args:id==='custom'?['user-script.js']:[]}});
      await app.router.inference.saveModel({id,name:id,connectionId:id,model:'default'});
      if(id!=='unused')app.store.createRun({id,requestId:id,conversationId:chat.id,profileId:id,epoch:0,
        state:'succeeded',input:'fixture',source:'human',createdAt:new Date().toISOString(),meta:{}});
    }
    if(scenario==='restore')app.store.set('restore.info',{at:new Date(Date.now()+60000).toISOString()});
    if(scenario==='adoptedAfterRestore')app.store.set('restore.info',{at:new Date(Date.now()-60000).toISOString()});
    if(scenario==='manual'||scenario==='revoked'){
      await app.registry.call('workers.launchTrust',{id:'used',trust:false,revision:(await app.workerLaunches.saved('used')).revision},ui);
      if(scenario==='revoked')app.workerLaunches.revoke('used');
    }
    await app.workerLaunches.migrateInstalled();
    const mode=async(id:string)=>(await app.workerLaunches.saved(id)).mode;
    assert.equal(await mode('used'),['local','adoptedAfterRestore'].includes(scenario)?'trusted':scenario==='manual'?'manual':'unconfigured');
    assert.equal(await mode('custom'),'unconfigured');
    assert.equal(await mode('unused'),'unconfigured');
    app.workerLaunches.revoke('used');
    await app.workerLaunches.migrateInstalled();
    assert.equal(await mode('used'),'unconfigured');
  }
});

test('a rejected machine-local write rolls back the connection and a changed manual command cannot be probed',async t=>{
  const app=await setup(t,['worker-acp']);
  const id='manual';
  const connection={id,name:'demo',deployment:'harness',adapterId:'worker-acp.provider',config:{command:process.execPath}};
  const launch=await app.registry.call('workers.previewLaunch',connection,ui);
  const save=()=>app.registry.call('connections.save',{...connection,launch:{automatic:false,revision:launch.revision}},ui);
  const dir=join(app.runtime,'credentials','worker-launches.json');
  await mkdir(dir,{recursive:true});
  await assert.rejects(save());
  assert.equal(app.store.document('connections',id),undefined);
  const {rmdir}=await import('node:fs/promises');
  await rmdir(dir);
  await save();
  await app.router.inference.saveConnection({...connection,config:{...connection.config,args:['other.js']}});
  assert.equal((await app.workerLaunches.saved(id)).mode,'changed');
  await assert.rejects(app.registry.call('connections.test',{id},ui),/已改变/);
});

test('trusted custom worker starts unattended after restart but cannot approve a terminal call', async (t) => {
  const runtime = await temporary(t),
    cwd = await temporary(t),
    file = join(cwd, 'fixture.cjs');
  await writeFile(
    file,
    `
 const send=x=>console.log(JSON.stringify({jsonrpc:'2.0',...x}));let turn;
 require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
   const {id,method,result}=JSON.parse(line);
   if(method==='initialize')send({id,result:{protocolVersion:1,agentCapabilities:{}}});
   if(method==='session/new')send({id,result:{sessionId:'test'}});
   if(method==='session/prompt'){
     turn=id;
     send({id:'permission',method:'session/request_permission',params:{sessionId:'test',toolCall:{toolCallId:'a',kind:'execute',title:'terminal'},options:[{kind:'allow_once',optionId:'yes'},{kind:'reject_once',optionId:'no'}]}});
   }
   if(id==='permission'){
    send({method:'session/update',params:{sessionId:'test',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:result.outcome.optionId}}}});
    send({id:turn,result:{stopReason:'end_turn'}});
   }
 });
 `,
  );
  const id = 'client';
  const create = () => Application.create({ runtime, project, plugins: ['worker-acp'] });
  const first = await create();
  try {
    await first.router.inference.saveConnection({
      id,
      adapterId: 'worker-acp.provider',
      name: 'Custom',
      config: { command: process.execPath, args: [file], cwd },
      deployment: 'harness',
    });
    await first.router.inference.saveModel({
      id,
      name: 'Demo',
      connectionId: id,
      model: 'default',
    });
    const connection=first.router.inference.connections().find(c=>c.id===id)!;
    const {revision}=await first.registry.call('workers.previewLaunch',connection,ui);
    await first.registry.call('connections.save',{...connection,launch:{automatic:true,revision}},ui);
  } finally {
    await first.close();
  }
  const app = await create();
  try {
    const host = app.router.backends.get('acp')!;
    const request = {
      profile: app.router.profile(id),
      requestId: 'work',
      principal: { personaId: 'one', conversationId: 'task' },
      signal: AbortSignal.timeout(6000),
      messages: [{ role: 'user' as const, text: 'fixture' }],
      permissions: conversationPermissions.parse({ acp: { approvals: 'ask', terminal: false } }),
      onInteraction: async () => {
        throw Error('unexpected approval');
      },
    };
    assert.equal((await host.generate(request)).text, 'no');
    assert.equal((await host.generate({...request,requestId:'next'})).text,'no');
    await app.registry.call('workers.launchTrust', { id, trust: false, revision:(await app.workerLaunches.saved(id)).revision }, ui);
    assert.equal((await app.workerLaunches.saved(id)).mode,'manual');
    await assert.rejects(
      host.generate({ ...request, onInteraction: async () => ({ decision: 'deny' }) }),
      /未授权/,
    );
  } finally {
    await app.close();
  }
});

test('AGY adoption only moves the former preset, retaining references and a revoked CLI grant', async (t) => {
  const runtime = await temporary(t);
  const marker = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = runtime;
  try {
    const command = join(runtime, 'agy', 'bin', 'agy.exe');
    const config = { command, args: ['acp', '--sandbox', '--disable-telemetry'], cwd: '' };
    const first = await Application.create({ runtime, project, plugins: ['worker-acp'] });
    try {
      const saved = await first.router.inference.saveConnection({
        id: 'existing',
        adapterId: 'worker-acp.provider',
        name: 'Example',
        deployment: 'harness',
        config,
      });
      assert.equal(adoptAntigravity({ ...saved, config: { ...config, args: ['acp'] } }), undefined);
      await first.router.inference.saveModel({
        id: 'old-model',
        name: 'Demo',
        connectionId: 'existing',
        model: 'default',
      });
      first.store.set('plugins.intent', { 'worker-acp': true });
      first.store.set('sample.tasks', [{ profileId: 'old-model' }]);
      const client = first.cliAccess.worker(first.router.profile('old-model'));
      const row = (await first.registry.call('cliAccess.list', {}, ui)).clients.find(
        (p: any) => p.worker,
      );
      client.release();
      await first.registry.call('cliAccess.revoke', { id: row.id }, ui);
    } finally {
      await first.close();
    }
    const second = await Application.create({ runtime, project });
    try {
      const profile = second.router.profile('old-model');
      assert.equal(profile.kind, 'agy');
      assert.equal(profile.connectionId, 'existing');
      assert.deepEqual(second.store.get('sample.tasks', []), [{ profileId: 'old-model' }]);
      assert.equal(
        second.router.executors.describe(profile, second.router.backend(profile)).protocol,
        'acp-stdio',
      );
      assert.deepEqual(profile.args, config.args);
      await second.plugins.disable('worker-acp');
      assert.equal(second.router.profile('old-model').kind, 'agy');
      assert.equal(
        (await second.registry.call('cliAccess.list', {}, ui)).clients.filter(
          (p: any) => p.worker && p.enabled,
        ).length,
        0,
      );
    } finally {
      await second.close();
    }
  } finally {
    if (marker === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = marker;
  }
});
