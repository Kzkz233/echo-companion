import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { Application } from '../apps/server/application.ts';
import { latestDaily } from '../packages/kernel/schedule-policy.ts';
import { project, setup, temporary, until } from './helpers.ts';
import { profileSchema } from '../packages/contracts/index.ts';
import { internal } from '../packages/kernel/registry.ts';
import { serve } from '../apps/server/http.ts';
import { seedProfile } from '../scripts/inference-fixture.ts';

// Simulate the ACP side only. It spawns the real task adapter and calls the
// actual registry through its stdio transport. No model, remote API or user data.
const fixture = (expectHistory:boolean) => `
const readline=require('node:readline'),{spawn}=require('node:child_process');
const send=v=>console.log(JSON.stringify({jsonrpc:'2.0',...v}));
const result=(id,result)=>send({id,result});
let agent,seq=0,waiting=new Map(),done,session;
const requests=new Map();
const check=async (call,expected,partial=false,overrides={})=>{
 const id='permission-'+(++seq);
 const toolCall={kind:'execute',toolCallId:id,...call};
 send({method:'session/update',params:{sessionId:'fixture',update:{...toolCall,sessionUpdate:'tool_call',status:'pending'}}});
 const answer=await new Promise(ok=>{
   requests.set(id,ok);
   send({method:'session/request_permission',id,params:{sessionId:'fixture',toolCall:partial?{toolCallId:id,...overrides}:toolCall,
      options:[{kind:'allow_always',optionId:'all'},{kind:'allow_once',optionId:'once'},{kind:'reject_once',optionId:'deny'}]}});
 });
 if(answer?.outcome?.optionId!==expected)throw Error('Unexpected ACP decision: '+id+' '+JSON.stringify(answer));
 send({method:'session/update',params:{sessionId:'fixture',update:{toolCallId:id,sessionUpdate:'tool_call_update',status:expected==='once'?'completed':'failed'}}});
};
const typed=(ToolName,Arguments,ServerName='echo')=>{
 const args={ToolName,Arguments,ServerName};
 return {name:'call_mcp_tool',title:'MCP Tool '+ToolName,args,rawInput:args};
};
const req=(method,params)=>new Promise((resolve,reject)=>{
 const id=++seq;waiting.set(id,v=>v.error?reject(Error(v.error.message)):resolve(v.result));
 agent.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\\n');
});
readline.createInterface({input:process.stdin}).on('line',async line=>{
 const {id,method,params}=JSON.parse(line);
 if(requests.has(id)){requests.get(id)(JSON.parse(line).result);requests.delete(id);return;}
 try{
 if(method==='initialize')return result(id,{protocolVersion:1,agentCapabilities:{}});
 if(method==='session/new'){
   const server=params.mcpServers[0];if(!server)throw Error('Missing server');
   agent=spawn(server.command,server.args,{env:{...process.env,...Object.fromEntries(server.env.map(x=>[x.name,x.value]))},windowsHide:true});
   readline.createInterface({input:agent.stdout}).on('line',line=>{const msg=JSON.parse(line);waiting.get(msg.id)?.(msg);waiting.delete(msg.id)});
   await req('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'fixture',version:'1'}});
   agent.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\\n');
   return result(id,{sessionId:'fixture'});
 }
 if(method==='session/prompt'){
   const sent=JSON.stringify(params.prompt);
   if(sent.includes('archived-instruction')||(${expectHistory}&&!sent.includes('recent-note'))||sent.length>50000)
     throw Error('Expected bounded history, not a replay or an empty conversation');
   const jobId=JSON.stringify(params.prompt.at(-1)).match(/本次整理编号：([a-z0-9-]+)/)[1];
   const {tools}=await req('tools/list',{});
   if(!tools.some(t=>t.name==='review_finish')||tools.some(t=>t.name==='memory_change'||t.name.startsWith('knowledge_')))throw Error('Unexpected tools');
   const first=typed('review_readMaterial',{jobId,index:0});
   await check({title:first.title,rawInput:{command:'synthetic'}},'deny');
   await check({...first,name:'run_command'},'deny');
   await check(typed('review_readMaterial',{jobId},'other'),'deny');
   await check(typed('memory_change',{jobId}),'deny');
   await check(first,'deny',true,{rawInput:{command:'synthetic'}});
   const call=async (name,args)=>{
     const input={jobId,...args};
     await check(typed(name,input),'once',name==='review_readMaterial');
     return req('tools/call',{name,arguments:input});
   };
   const early=await call('review_finish',{report:'early'});if(!early.isError)throw Error('Skipped checkpoint');
   for(const [name,args] of [['review_readMaterial',{index:0}],['review_checkpoint',{packetIndex:0,candidates:[]}],['review_finish',{report:'checked',notes:'fixture'}]]){
     const value=await call(name,args);
     if(value.isError)throw Error(value.content[0].text);
   }
   const closed=require('node:events').once(agent,'close');
   agent.stdin.end();
   await closed;
   send({method:'session/update',params:{sessionId:'fixture',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done'}}}});
   result(id,{stopReason:'end_turn'});
 }
 }catch(e){send({id,error:{code:-32603,message:e.message}})}
}).on('close',()=>agent?.kill());
`;
test('Review switches a long-lived session to ACP and uses scoped tools, checkpoints and a completion receipt', async (t) => {
  const app = await setup(t);
  await app.plugins.enable('worker-acp');
  await app.router.inference.refresh();
  const file = join(await temporary(t), 'agent.cjs');
  await writeFile(file, fixture(true));
  const http = await serve(app, { webRoot: app.project });
  t.after(() => http.close());
  seedProfile(
    app,
    profileSchema.parse({
      id: 'worker',
      name: 'Native worker',
      kind: 'acp',
      model: 'default',
      command: process.execPath,
      args: [file],
    }),
  );
  const choice = app.router.profiles().find((p) => p.id === 'worker')!;
  assert(choice.eligibility.tasks.some((task) => task === 'review.generate'));
  assert.equal(choice.eligibility.conversation, false);
  const role = await app.registry.call(
    'persona.character.commit',
    {
      requestId: 'fixture',
      draft: {
        persona: { id: 'example', name: 'Example', prompt: 'Synthetic' },
        features: ['memory', 'review'],
        profileId: 'test',
      },
    },
    internal,
  );
  app.store.append(role.mainConversationId, 'user', 'human', 'Synthetic material');
  await app.registry.call(
    'automation.save',
    {
      type: 'review.policies',
      id: 'host',
      settings: {
        personaId: 'example',
        profileId: 'worker',
        enabled: false,
        autoApply: false,
        report: false,
        sourceIds: [],
        targetIds: [],
        conversationScope: 'selected',
        conversationIds: [role.mainConversationId],
      },
    },
    internal,
  );
  const old = app.router.workSessions.register({
    id: 'review-host', personaId: 'example', parentConversationId:role.mainConversationId,
    title: 'Review', origin: { type:'review.policies', id:'host', name:'Review', owner:'review' },
  });
  app.store.saveBinding({conversationId:old.conversationId,profileId:'test',state:'active',epoch:3});
  const previous=app.store.append(old.conversationId,'system','delegation','archived-instruction'.repeat(10000));
  app.store.append(old.conversationId,'assistant','delegation','recent-note');
  const ui={...internal,kind:'ui' as const};
  const connection=app.router.inference.connections().find(c=>c.id==='worker')!;
  const launch=await app.registry.call('workers.previewLaunch',connection,ui);
  await app.registry.call('connections.save',{...connection,launch:{automatic:true,revision:launch.revision}},ui);
  const questions:string[]=[];
  const off=app.events.subscribe(e=>{if(e.type==='interaction.changed')questions.push(e.type)});
  t.after(off);
  const job = await app.reviews.start('example', 'worker-test');
  const read = () => app.reviews.jobs().find((j) => j.id === job.id)!;
  await until(() => ['completed', 'paused', 'failed'].includes(read().state), 12500);
  assert.equal(read().state, 'completed', read().error ?? 'Worker did not finish');
  assert.equal(read().execution?.runtime, 'worker');
  assert.equal(read().nextPacket, 1);
  assert.equal(read().agentFinished, true);
  assert.equal(read().workerConversationId,old.conversationId);
  assert.equal(app.store.message(previous.id)?.text,previous.text);
  assert.equal(app.store.binding(old.conversationId)?.epoch,4);
  assert.equal(app.store.binding(old.conversationId)?.profileId,'worker');
  assert.deepEqual(questions,[]);
  assert.equal(app.store.document<any>('work-authorities', read().workerConversationId!)?.active, false);
  assert.equal(app.store.documents('memory-changes').length, 0);
});

test('two scheduled reviews after reconnecting to the runtime need no approval listener and consume each slot once', async t => {
  const runtime=await temporary(t);
  const file=join(await temporary(t),'scheduled.cjs');
  await writeFile(file,fixture(false));
  const create=async()=>{
    const app=await Application.create({runtime,project});
    app.clock.pause();
    return app;
  };
  const first=await create();
  const ui={...internal,kind:'ui' as const};
  let chat:string;
  try{
    await first.registry.call('plugins.enable',{id:'worker-acp',enabled:true},ui);
    await first.router.inference.refresh();
    seedProfile(first,profileSchema.parse({id:'test',name:'Test',kind:'api',endpoint:'http://127.0.0.1:1/v1',model:'synthetic'}));
    const connection={id:'local',name:'Fixture',adapterId:'worker-acp.provider',deployment:'harness',config:{command:process.execPath,args:[file]}};
    const launch=await first.registry.call('workers.previewLaunch',connection,ui);
    await first.registry.call('connections.save',{...connection,launch:{automatic:true,revision:launch.revision}},ui);
    await first.registry.call('profiles.save',{id:'worker',connectionId:'local',name:'Scheduled',model:'default'},ui);
    const role=await first.registry.call('persona.character.commit',{requestId:'fixture',
      draft:{persona:{id:'example',name:'Example',prompt:'Synthetic'},features:['memory','review'],profileId:'test'}},ui);
    chat=role.mainConversationId;
    await first.registry.call('automation.save',{type:'review.policies',id:'host',settings:{
      personaId:'example',profileId:'worker',enabled:true,mode:'daily',hour:7,minute:0,timezone:'Asia/Shanghai',
      autoApply:false,report:false,sourceIds:[],targetIds:[],conversationScope:'selected',conversationIds:[chat]}},ui);
  }finally{await first.close()}
  const app=await create();
  const http=await serve(app,{webRoot:project});
  try{
    const due=latestDaily(Date.now()+2*86400000,7,0,'Asia/Shanghai');
    app.store.set('review.nextSlot.host',due);
    for(let day=0;day<2;day++){
      app.store.append(chat,'user','human','Material '+day);
      const now=new Date(due+day*86400000+100);
      await app.reviews.tick(now);
      await until(()=>app.reviews.jobs().filter(j=>['completed','paused','failed'].includes(j.state)).length===day+1,15000);
      await app.reviews.tick(now);
      const jobs=app.reviews.jobs();
      assert.equal(jobs.length,day+1);
      for(const j of jobs){
        assert.equal(j.state,'completed',j.error??'Review failed');
        assert.equal(j.agentFinished,true);
        assert.equal(j.execution?.runtime,'worker');
        assert.equal(j.nextPacket,1);
      }
    }
    await app.registry.call('workers.launchTrust',{id:'local',trust:false,revision:(await app.workerLaunches.saved('local')).revision},ui);
    app.store.append(chat,'user','human','Must stay queued');
    await app.reviews.tick(new Date(due+2*86400000+100));
    assert.equal(app.reviews.jobs().length,2);
    const {types}=await app.registry.call('automation.instances',{type:'review.policies',brief:true},ui);
    assert.equal(types[0].items.find((i:any)=>i.id==='host').launchIssue,'manual');
  }finally{await http.close();await app.close()}
});
