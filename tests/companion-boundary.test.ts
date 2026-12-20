import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { setup, project, temporary, until, FakeBackend } from './helpers.ts';
import { characterDraft } from '../plugins/persona/character-contracts.ts';
import { AcpBackend } from '../packages/backends/acp.ts';
import { internal } from '../packages/kernel/registry.ts';
import { conversationPermissions } from '../packages/contracts/interaction.ts';
import { profileSchema, observationConfigSchema, type GenerateRequest } from '../packages/contracts/index.ts';
import { serve } from '../apps/server/http.ts';
import { echoToolPermissions } from '../packages/kernel/tool-access.ts';

async function fixture(t:Parameters<typeof setup>[0]) {
  const app=await setup(t,['persona','knowledge','memory','delegation','observation']);
  const personaId='fixture-reader';
  const {mainConversationId:conversationId}=await app.registry.call('persona.character.commit',{
    requestId:'setup-reader',draft:characterDraft.parse({
      persona:{id:personaId,name:'Reader',prompt:'Test companion'},profileId:'test',
      features:['memory','delegation','observation'],independentToolGrants:true,
      toolPermissions:['memory.read','knowledge.read','delegation.read','delegation.write','persona.read'],
      configurations:{delegation:{autonomous:true,concurrency:1,reportOnCompletion:false,toolPermissions:['memory.read','knowledge.read']}},
    }),
  },internal);
  const principal={personaId,conversationId};
  const caller={...principal,kind:'mcp' as const,permissions:echoToolPermissions(app.store,false,principal,app.plugins.characterPermissions())};
  return {app,principal,caller};
}

test('main session can schedule and ask typed questions but cannot call raw plugin, file or terminal operations',async t=>{
  const {app,principal,caller}=await fixture(t);
  const before=app.store.document('characters',principal.personaId);
  const profile=app.router.profile('test');
  const backend=app.router.executionBackend(profile,principal.conversationId);
  const tools=await backend.toolCatalog!({principal,permissions:conversationPermissions.parse({pi:{tools:'ask',terminal:true,fullAccess:true}})});
  assert(tools.some(row=>row.name==='delegation_lookup'));
  assert(tools.some(row=>row.name==='delegation_request'));
  assert(!tools.some(row=>/^(memory_|knowledge_|bash$|read$|write$|edit$|terminal)/.test(row.name)));
  await assert.rejects(app.registry.call('knowledge.search',{query:'fixture'},caller),/权限/);
  await assert.rejects(app.registry.call('knowledge.search',{query:'fixture'},{...caller,personaId:'different'}),/权限/);
  const look=(data:object)=>app.registry.call('delegation.lookup',{topic:'knowledge',query:'fixture',...data},caller);
  await assert.rejects(look({vaultId:'private'}));
  const result=await look({});
  assert.equal(app.store.receipt(result.requestId)?.state,'completed');
  assert.deepEqual(app.store.document('characters',principal.personaId),before);
  const config=app.store.document<any>('character-settings.delegation',principal.personaId);
  app.store.put('character-settings.delegation',principal.personaId,{...config,toolPermissions:[]});
  await assert.rejects(look({}),/未获授权/);
});

test('local MCP query keys cannot administer Echo, widen scope or survive revocation',async t=>{
  const {app,principal}=await fixture(t);
  const http=await serve(app,{webRoot:join(project,'dist/web')});t.after(()=>http.close());
  const {personaId}=principal;
  const list=()=>app.registry.call('queryClients.list',{personaId},internal);
  const key=(await list()).options.find((o:any)=>o.topic==='knowledge').key;
  const {id,token}=await app.registry.call('queryClients.create',{personaId,topics:[key],label:'Test client'},internal);
  assert(!JSON.stringify(await list()).includes(token));
  assert(!JSON.stringify(app.store.documents('query-clients')).includes(token));
  const send=(path='/mcp',method='tools/list',params={})=>fetch('http://127.0.0.1:'+http.port+path,{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),
  });
  assert.equal((await send('/rpc')).status,401);
  assert.equal((await send('/cli')).status,401);
  const catalog=await (await send()).json();
  assert.deepEqual(catalog.result.tools.map((row:any)=>row.name),['echo_lookup']);
  const ask=async(topic:string)=>(await send('/mcp','tools/call',{name:'echo_lookup',arguments:{topic,query:'fixture'}})).json();
  assert.match((await ask('knowledge')).result.content[0].text,/requestId/);
  const other=await ask('memory');
  assert(other.error || other.result.isError);
  app.store.set('mcp.permissions',[]);
  assert.equal((await send()).status,401);
  app.store.set('mcp.permissions',['knowledge.read']);
  await app.registry.call('queryClients.revoke',{id},internal);
  assert.equal((await send()).status,401);
});

test('sequenced delegation frees capacity until a predecessor finishes and binds its evidence to the next attempt',async t=>{
  const {app,principal}=await fixture(t);
  const host=new FakeBackend();
  app.router.backends.set('api',host);
  let release!:()=>void;
  const wait=new Promise<void>(resolve=>{release=resolve});
  host.responder=async()=>{await wait;return {text:'checked sample 417'}};
  const request=(requestId:string,dependsOn?:string[])=>app.registry.call('delegation.request',{
    conversationId:principal.conversationId,requestId,goal:'Read '+requestId,acceptance:'Return result',dependsOn
  },internal);
  const first=await request('a');
  await until(()=>host.calls.length===1);
  try {
    const next=await request('b',[first.id]);
    assert(next.waitingForInputs);
    assert.equal((await request('b',[first.id])).id,next.id);
    await assert.rejects(request('c',['missing']),/前置任务/);
    assert.equal(host.calls.length,1);
    release();
    await until(()=>app.store.document<any>('delegated-tasks',next.id)?.state==='completed');
    assert.equal(host.calls.length,2);
    assert.match(host.calls[1].messages.at(-1)!.text,/checked sample 417/);
  }finally{release()}
});

test('observation with a changed service cannot dispatch until a user confirms the destination',async t=>{
  const {app,principal}=await fixture(t);
  t.mock.method(app.observations,'syncSampler' as any,()=>{});
  const config=observationConfigSchema.parse({...principal,enabled:true,allowlist:[{id:'x',type:'process',value:'fixture.exe'}]});
  app.observations.configure(config);
  const profile=app.observations.visionModel(config).profile;
  const connection=app.store.document<any>('connections',profile.connectionId!);
  app.store.put('connections',connection.id,{...connection,config:{...connection.config,endpoint:'http://127.0.0.1:2/v1'}});
  assert.throws(()=>app.observations.visionModel(config),/截图接收服务/);
  app.observations.pinExistingDestinations();
  assert.throws(()=>app.observations.visionModel(config),/截图接收服务/);
  app.observations.configure(config);
  assert.equal(app.observations.visionModel(config).profile.endpoint,'http://127.0.0.1:2/v1');
});

test('optional ACP client negotiates, asks only for one-use grants, ignores replay and unloads',async t=>{
  const app=await setup(t,[]);
  assert(!app.router.backends.has('acp'));
  await app.plugins.enable('worker-acp');
  await app.router.inference.refresh();
  assert(app.router.inference.adapter('worker-acp.provider').workerOnly);
  const root=await temporary(t), file=join(root,'host.cjs');
  await writeFile(file,`
    const send=v=>console.log(JSON.stringify({jsonrpc:'2.0',...v}));
    const update=text=>send({method:'session/update',params:{sessionId:'case',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
    let job;
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {method,params,id,result}=JSON.parse(line);
      if(method==='initialize') send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
      if(method==='session/new')send({id,result:{sessionId:'case'}});
      if(method==='session/load'){update('replay');send({id,result:{}})}
      if(method==='session/prompt'){
        job=id;
        send({id:900,method:'session/request_permission',params:{sessionId:'case',toolCall:{title:'Fixture'},options:[{optionId:'all',kind:'allow_always'},{optionId:'one',kind:'allow_once'}]}});
      }
      if(id===900){update(result.outcome.optionId);send({id:job,result:{stopReason:'end_turn'}})}
    });
  `);
  const host=app.router.backends.get('acp') as AcpBackend;
  const request:GenerateRequest={requestId:'job',signal:AbortSignal.timeout(10000),
    principal:{personaId:'fixture',conversationId:'work'},
    profile:profileSchema.parse({id:'acp',kind:'acp',name:'Fixture',command:process.execPath,args:[file],model:'default'}),
    permissions:conversationPermissions.parse({projectDirectory:root,acp:{approvals:'ask'}}),
    messages:[{role:'user',text:'fixture'}]};
  await assert.rejects(host.generate(request),/逐次审批/);
  let approvals=0;
  request.onInteraction=async()=>{approvals++;return {decision:'allow'}};
  const first=await host.generate(request);
  assert.equal(first.sessionId,'case');assert.equal(first.text,'one');
  const next=await host.generate({...request,sessionId:first.sessionId});
  assert.equal(next.text,'one'); assert.equal(approvals,4);
  await app.plugins.disable('worker-acp');
  assert(!app.router.backends.has('acp'));
});
