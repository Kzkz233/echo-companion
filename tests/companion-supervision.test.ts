import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeBackend, setup, submitFixtureReplies, until, temporary } from './helpers.ts';
import { internal } from '../packages/kernel/registry.ts';
import { characterDraft } from '../plugins/persona/character-contracts.ts';
import { taskHistory } from '../packages/kernel/task-history.ts';

for (const variant of ['partial', 'length', 'quota', 'mutating', 'unmanaged'] as const) {
  test('companion handoff: ' + variant, async t => {
    const app = await setup(t), fake = new FakeBackend();
    if (variant !== 'unmanaged') Object.assign(fake, { capabilities: () => ({
      enforcesReadOnly: true, events: true, images: false, steer: false, projectTools: true,
    }) });
    app.router.backends.set('api', fake);
    const workspace=await temporary(t);
    const rework = variant === 'partial' || variant === 'length';
    const role = await app.registry.call('persona.character.commit', {
      requestId: 'role', draft: characterDraft.parse({
        persona: {id:'test-role', name:'Synthetic', prompt:'Fixture'}, profileId:'test',
        features:['delegation','memory'], independentToolGrants:true,
        toolPermissions:['delegation.write', 'memory.write'],
        configurations:{delegation:{authorizationVersion:3,autonomous:true,reportOnCompletion:true,
          toolPermissions:[], workspaces:[{path:workspace,write:true}], approvals:'ask'}},
      })},internal);
    let task:any, childCalls=0, returns=0, final=0;
    const faults:unknown[]=[];
    fake.responder=async req=>{
      try {
        if (req.principal?.conversationId !== role.mainConversationId) {
          if (++childCalls === 1) {
            if (variant === 'quota') throw Error('HTTP 402 upstream-private-details');
            if (variant === 'length') throw Error('maximum context length upstream-private-details');
            return {text:'Not enough citations'};
          }
          assert.match(req.messages.at(-1)!.text, /Focus on the first section/);
          return {text:'Checked evidence'};
        }
        const agent = {kind:'agent' as const,...req.principal!,permissions:new Set(['delegation.write'])};
        const call = (name:string,args:any)=>app.registry.call('delegation.'+name,args,agent);
        if(!task) {
          task=await call('request',{requestId:'original',goal:'Check sources',acceptance:'Include evidence',
            ...(variant === 'mutating' ? {execution:{projectDirectory:workspace,write:true}} : {})});
          assert.equal(task.template.write,variant==='mutating');
          return submitFixtureReplies(req,'Accepted');
        }
        returns++;
        const body=req.messages.at(-1)!.text;
        assert.doesNotMatch(body,/upstream-private-details/);
        if(returns === 1 && ['partial','mutating','unmanaged'].includes(variant)) {
          await call('review',{taskId:task.id,attempt:1,decision:'needs-work',text:'Missing source'});
        }
        const again={taskId:task.id,requestId:'fix-'+returns,text:'Focus on the first section'};
        if (returns === 1 && rework) {
          assert.match(body,/一次返工/);
          await call('resume',again);
          assert.equal(req.reportDeferred?.(),true);
          await assert.rejects(call('resume',{...again,requestId:'duplicate'}));
          return {text:''};
        }
        await assert.rejects(call('resume',again));
        if(returns===2)await call('review',{taskId:task.id,attempt:2,decision:'accepted',text:'Verified'});
        final++;
        return submitFixtureReplies(req,'Final result');
      } catch(e){
        if (!(e instanceof Error && e.message.endsWith('upstream-private-details'))) faults.push(e);
        throw e;
      }
    };
    await app.router.send({requestId:'origin',conversationId:role.mainConversationId,text:'Check the sources'});
    await until(()=>faults.length>0 || final===1,10000);
    assert.deepEqual(faults,[]);
    await until(()=>!app.router.isBusy(role.mainConversationId));
    assert.equal(returns,rework?2:1);
    assert.equal(childCalls,rework?2:1);
    const rows=taskHistory(app.store,app.deliveries,'delegation',task.id,'test-role');
    assert.equal(rows.filter(r=>r.handoff==='revising').length,rework?1:0);
    assert.equal(app.store.allMessages(role.mainConversationId).filter(m=>m.source==='handoff'&&m.role==='assistant').length,1);
    if(rework)assert.equal(app.store.document<any>('delegated-tasks',task.id)?.acceptanceStatus,'accepted');
  });
}
