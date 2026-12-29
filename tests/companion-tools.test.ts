import test from 'node:test';
import assert from 'node:assert/strict';
import {setup} from './helpers.ts';
import {internal} from '../packages/kernel/registry.ts';
import {echoToolPermissions} from '../packages/kernel/tool-access.ts';
import {acpPrompt} from '../packages/backends/acp.ts';
import {dshPatchEntries,resolveDshBaseUrl,serializeDshPatch} from '../packages/backends/dsh-provider.ts';
import {profileSchema,type ModelInput} from '../packages/contracts/index.ts';
import {parse} from 'yaml';

test('new companions get shared tools; existing restrictions survive unrelated edits; revocation is immediate',async t=>{
 const app=await setup(t,['persona','knowledge','memory','delegation','observation']);
 const call=(name:string,v:any)=>app.registry.call(name,v,internal);
 const create=(id:string,old:boolean)=>call('persona.character.commit',{requestId:id,draft:{
   persona:{id,name:'Sample',prompt:'Fixture'},profileId:'test',features:['delegation'],
   ...(old?{independentToolGrants:true,toolPermissions:['persona.read']}:{}),
   configurations:{delegation:{autonomous:true}},permissions:{pi:{tools:'none',echoTools:'ask'}}
 }});
 const current=await create('current',false),prior=await create('prior',true);
 const allowed=(role:any)=>echoToolPermissions(app.store,false,{conversationId:role.mainConversationId,personaId:role.persona.id},app.plugins.characterPermissions());
 assert(allowed(current).has('knowledge.read'));
 assert(!allowed(prior).has('knowledge.read'));
 assert(!allowed(current).has('knowledge.write'));
 const set=(revision:number,mode:string,permission='knowledge.read')=>app.registry.call('tools.configure',{revision,mode,permission},{kind:'ui',permissions:new Set(['system.write'])});
 await assert.rejects(call('tools.configure',{revision:0,permission:'knowledge.read',mode:'enabled'}));
 await assert.rejects(set(0,'enabled','arbitrary.tool'));
 await set(0,'disabled');
 assert(!allowed(current).has('knowledge.read'));
 await assert.rejects(set(0,'enabled'));
 await set(1,'enabled');
 assert(allowed(prior).has('knowledge.read'));
 await set(2,'default');
 assert(!allowed(prior).has('knowledge.read'));
 assert(allowed(current).has('knowledge.read'));
 const op=app.registry.list(internal,true).find(o=>o.name==='delegation.request')!;
 const args=JSON.stringify(op.toolInputSchema);
 for(const field of ['terminal','toolPermissions','fullAccess'])assert(!args.includes('"'+field+'"'));
 await assert.rejects(app.registry.call('delegation.request',{requestId:'tamper',goal:'test',acceptance:'done',execution:{fullAccess:true}},
 {kind:'agent',personaId:current.persona.id,conversationId:current.mainConversationId,permissions:allowed(current)}));
 assert.equal(app.store.documents('delegated-tasks').length,0);
});

test('ACP handoff retains bounded dialogue, not old screenshots, tools or executable prompts; resumed turns keep current instructions',()=>{
 const history:ModelInput[]=[{role:'system',text:'scope'},{role:'user',text:'older '.repeat(8000)},
 {role:'tool',text:'old-parameters'},{role:'user',text:'old-request',images:[{mimeType:'image/png',data:'old-screenshot'}]},
 {role:'assistant',text:'confirmed progress'},{role:'system',context:'turn',text:'current constraints'},{role:'user',text:'now'}];
 const blocks=acpPrompt(history,false,false);
 const transcript=JSON.stringify(blocks);
 assert(transcript.length<25500);
 assert.match(transcript,/confirmed progress/);
 assert.doesNotMatch(transcript,/old-parameters|old-screenshot/);
 assert.deepEqual(blocks.at(-1),{type:'text',text:'now'});
 assert.deepEqual(acpPrompt(history,false,true),blocks.slice(-2));
});

test('DSH ACP provider settings are declarative, without credential literals or injected servers',()=>{
 const p=profileSchema.parse({id:'custom',name:'Fixture',model:'test',kind:'dsh',provider:'fixture',apiKeyRef:'private-key',endpoint:'http://127.0.0.1:12345/v1',reasoning:'high'});
 const wire=serializeDshPatch(dshPatchEntries(p));
 assert.doesNotMatch(wire,/mcp|private-key|!!js/i);
 const config=parse(wire)[1].insert[0].config.providers.fixture;
 assert.equal(config.apiKeyEnv,'ECHO_DSH_API_KEY');
 assert.equal(config.models[0].id,'test');
 assert.equal(config.models[0].reasoningEfforts.high,'high');
 assert.equal(resolveDshBaseUrl('deepseek-official','https://api.deepseek.com/v1'),'https://api.deepseek.com/anthropic');
 assert.equal(resolveDshBaseUrl('deepseek-official',p.endpoint),p.endpoint);
});