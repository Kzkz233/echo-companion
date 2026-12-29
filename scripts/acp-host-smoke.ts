/** Run explicitly with: pnpm exec tsx scripts/acp-host-smoke.ts codex|dsh [executable] [dsh-bin.js] */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {codexPort,dshPort} from '../packages/backends/acp-presets.ts';
import {Store} from '../packages/kernel/store.ts';
import {profileSchema} from '../packages/contracts/index.ts';
import {conversationPermissions} from '../packages/contracts/interaction.ts';

const [kind,command=kind,script]=process.argv.slice(2);
assert(kind==='codex'||kind==='dsh');
const root=await mkdtemp(join(tmpdir(),'echo-acp-smoke-'));
const store=new Store(join(root,'data','echo.sqlite'));
let count=0;
const server=createServer((req,res)=>{
  req.resume();
  req.on('end',()=>{
    if(req.url?.includes('models')){
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({data:[{id:kind==='codex'?'gpt-5':'deepseek-v4-flash'}]}));
      return;
    }
    if(!req.url?.match(/\/(messages|responses)(\?|$)/)) { res.writeHead(404).end(); return; }
    const text='echo local result '+ ++count;
    const id='resp_fixture_'+count;
    const item={type:'message',id:'m'+count,role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]};
    const parts=kind==='codex'?[
      {type:'response.created',response:{id,status:'in_progress'}},
      {type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',content:[]}},
      {type:'response.output_text.delta',output_index:0,content_index:0,item_id:item.id,delta:text},
      {type:'response.output_item.done',output_index:0,item},
      {type:'response.completed',response:{id,status:'completed',output:[item],usage:{input_tokens:2,output_tokens:3,total_tokens:5}}}
    ]:[
      {type:'message_start',message:{id,type:'message',role:'assistant',model:'deepseek-v4-flash',content:[],usage:{input_tokens:1,output_tokens:0}}},
      {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
      {type:'content_block_delta',index:0,delta:{type:'text_delta',text}},
      {type:'content_block_stop',index:0},
      {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:2}},
      {type:'message_stop'}
    ];
    res.setHeader('Content-Type','text/event-stream');
    for(const part of parts)res.write('event: '+part.type+'\ndata: '+JSON.stringify(part)+'\n\n');
    res.end();
  });
});
await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
const endpoint='http://127.0.0.1:'+(server.address() as {port:number}).port;
const runtime=join(root,'data'),workspace=join(root,'fixture-workspace');
const host=kind==='codex'?codexPort(runtime,store):dshPort(runtime,store,async()=>'local-only');
try{
  await mkdir(workspace);
  if(kind==='codex'){
    const home=join(runtime,'harnesses','codex','fixture');
    await mkdir(home,{recursive:true});
    await writeFile(join(home,'config.toml'),[
      'model_provider="fixture"','model="gpt-5"','check_for_update_on_startup=false',
      '[model_providers.fixture]','name="Local fixture"','base_url="'+endpoint+'/v1"',
      'wire_api="responses"','requires_openai_auth=false',''
    ].join('\n'));
  } else store.put('dsh-sessions','old',{admitted:true});
  for(const provider of kind==='codex'?['fixture']:['deepseek-official','fixture']){
    const profile=profileSchema.parse({kind,command,args:script?[script]:[],endpoint,provider,id:provider,
      name:'Fixture',apiKeyRef:'local',api:'anthropic-messages',model:kind==='codex'?'default':'deepseek-v4-flash'});
    let sessionId:string|undefined=kind==='dsh'?'old':undefined;
    for(let n=0;n<2;n++){
      const before=count;
      const result=await host.generate({
        profile,sessionId,requestId:provider+'-'+n,principal:{conversationId:'conversation',personaId:'fixture'},
        signal:AbortSignal.timeout(35000),onInteraction:async()=>({decision:'deny'}),
        permissions:conversationPermissions.parse({projectDirectory:workspace,acp:{approvals:'ask'}}),
        messages:[{role:'user',text:'Return a synthetic reply; no tools.'}]
      });
      assert(count>before && result.text.includes('echo local result'));
      assert(result.sessionId && result.sessionId!=='old');
      if(n) assert.equal(sessionId,result.sessionId);
      sessionId=result.sessionId;
    }
    console.log(kind,provider,'local inference and resume passed');
  }
}finally{
  await host.close?.();
  store.close();
  server.closeAllConnections();
  server.close();
  await rm(root,{recursive:true,force:true,maxRetries:3});
}
