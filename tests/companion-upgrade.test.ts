import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { temporary, setup } from './helpers.ts';
import { seedProfile } from '../scripts/inference-fixture.ts';
import { profileSchema } from '../packages/contracts/index.ts';
import { conversationPermissions } from '../packages/contracts/interaction.ts';
import { internal } from '../packages/kernel/registry.ts';
import { cliOperation, commandList } from '../apps/server/cli-operations.ts';
import { AcpBackend } from '../packages/backends/acp.ts';
import { helpFor } from '../packages/contracts/cli.ts';

test('default chat changes only opted-in main bindings and does not overwrite a newer default', async (t) => {
  const a = await setup(t);
  seedProfile(a, profileSchema.parse({ kind: 'api', model: 'other', id: 'other', name: 'Other' }));
  for (const id of ['one', 'two'])
    await a.registry.call(
      'persona.character.commit',
      {
        requestId: id,
        draft: {
          persona: { id, name: id, prompt: 'Synthetic' },
          profileId: 'test',
          followDefault: id === 'one',
        },
      },
      internal,
    );
  const choose = (expected: string) =>
    a.registry.call('models.setDefault', { expected, profileId: 'other' }, internal);
  await choose('test');
  assert.equal(a.store.binding('main-one')?.profileId, 'other');
  assert.equal(a.store.binding('main-two')?.profileId, 'test');
  await assert.rejects(choose('test'), /刷新/);
});

test('CLI maintains a single knowledge page with a revision fence and request receipts', async (t) => {
  const a = await setup(t);
  const names = commandList(a).map((v) => v.id);
  assert(names.includes('knowledge move'));
  assert(!names.includes('credentials.save'));
  assert.match(helpFor('knowledge import'), /--folder PATH/);
  const save = {
    name: 'knowledge save',
    requestId: 'create',
    input: { vaultId: 'local', title: 'Alpha', text: 'Orchid notes' },
    confirm: true,
  };
  const doc = await cliOperation(a, save);
  assert(doc.id);
  const input = { vaultId: 'local', id: doc.id, revision: doc.revision, folder: 'Work' };
  const op = { name: 'knowledge move', requestId: 'move', input };
  await assert.rejects(cliOperation(a, op), /confirm/);
  await cliOperation(a, { ...op, dryRun: true });
  const out = await cliOperation(a, { ...op, confirm: true });
  assert.deepEqual(await cliOperation(a, { ...op, confirm: true }), out);
  await assert.rejects(
    cliOperation(a, { ...op, confirm: true, input: { ...input, folder: 'Other' } }),
    /编号/,
  );
  assert.match((await a.knowledge.read(doc.id)).logicalPath!, /^Work\//);
});

test('resume-only ACP: choices, effort, progress, no replay and a tool-only final', async (t) => {
  const home = await temporary(t),
    cwd = await temporary(t),
    file = join(home, 'fake.cjs');
  await writeFile(
    file,
    `
 const send=v=>console.log(JSON.stringify({jsonrpc:'2.0',...v}));
 let sid='agent-1',request,effort='low';
 const settings=()=>[{id:'effort',category:'thought_level',currentValue:effort,options:[{value:'low'},{value:'high'}]}];
 require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params,result}=JSON.parse(line);
 if(method==='initialize')send({id,result:{protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}}});
 if(method==='session/new'||method==='session/resume'){
 if(params.mcpServers.length||method==='session/resume'&&params.sessionId!==sid)process.exit(3);
 send({id,result:{sessionId:sid,configOptions:settings()}})}
 if(method==='session/set_config_option'){effort=params.value;send({id,result:{configOptions:settings()}})}
 if(method==='session/prompt'){
 if(effort!=='high'||params.prompt.length!==1)process.exit(2);
 request=id;send({id:'ask',method:'elicitation/create',params:{sessionId:sid,message:'Choose',requestedSchema:{type:'object',properties:{choice:{type:'string',enum:['A','B']}}}}})}
 if(id==='ask'&&result.content.choice==='B'){
 send({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'usage_update',used:120,size:240}}});
 send({id:request,result:{stopReason:'end_turn'}})}
 });
 `,
  );
  const host = new AcpBackend(home);
  const run = (sessionId?: string) =>
    host.generate({
      requestId: 'job',
      sessionId,
      principal: { personaId: 'one', conversationId: 'c' },
      reasoning: 'high',
      permissions: conversationPermissions.parse({
        projectDirectory: cwd,
        acp: { approvals: 'ask' },
      }),
      signal: AbortSignal.timeout(7000),
      profile: profileSchema.parse({
        name: 'Fixture',
        id: 'worker',
        model: 'default',
        kind: 'acp',
        command: process.execPath,
        args: [file],
      }),
      messages: sessionId
        ? [
            { role: 'user', text: 'previous' },
            { role: 'user', text: 'next' },
          ]
        : [{ role: 'user', text: 'first' }],
      onInteraction: async (q) =>
        q.kind === 'approval'
          ? { decision: 'allow' }
          : { decision: 'answer', answers: [{ id: 'choice', selected: ['B'] }] },
    });
  const first = await run();
  assert.equal(first.sessionId, 'agent-1');
  assert.equal(first.text, '');
  assert.equal((await run(first.sessionId)).usage?.contextTokens, 120);
  await host.close();
});

test('packed backup is restorable and refuses a changed payload', async (t) => {
  const a = await setup(t),
    dir = await temporary(t),
    target = await temporary(t);
  a.store.set('backup.config', { directory: dir, packed: true, keep: 2 });
  const saved = await a.backups.run(new AbortController().signal);
  assert((await a.backups.inspect(saved.directory)).valid);
  await a.plugins.enable('backup');
  const ui={...internal,kind:'ui' as const};
  const restore=await a.registry.call('backup.restore',{directory:saved.directory,target,confirmed:true},ui);
  assert(restore.restored);
  const switchTo=(destination:string)=>a.registry.call('backup.useRestored',{destination,confirmed:true},ui);
  await assert.rejects(switchTo(dir));
  await switchTo(restore.directory);
  const {applyStorageMigration,storageLocation}=await import('../packages/kernel/storage.ts');
  const anchor=await temporary(t);
  assert.equal(await storageLocation(anchor),anchor);
  assert.equal(await applyStorageMigration(anchor,a.runtime),restore.directory);
  assert.equal(await storageLocation(anchor),restore.directory);
  await writeFile(join(saved.directory, 'data.zip'), 'broken');
  await assert.rejects(a.backups.inspect(saved.directory), /备份/);
});

test('notification CLI freezes exactly one recipient and never starts a model turn', async (t) => {
  const app = await setup(t);
  const personaId = 'notify-fixture';
  const created = await app.registry.call(
    'persona.character.commit',
    {
      requestId: 'new-note',
      draft: { persona: { id: personaId, name: 'Notifier', prompt: 'Fixture' }, profileId: 'test' },
    },
    internal,
  );
  const { targets } = await cliOperation(app, { name: 'message targets', input: { personaId } });
  const target = targets.find((v: any) => v.id === 'core.chat');
  const input = {
    personaId,
    targetId: target.id,
    revision: target.revision,
    text: 'Synthetic notification',
  };
  const named = { name: 'message send', requestId: 'sample', input, confirm: true };
  const sent = await cliOperation(app, named);
  assert.equal(sent.deliveries.length, 1);
  assert.equal(sent.deliveries[0].state, 'delivered');
  await cliOperation(app, named);
  assert.equal(
    app.store.allMessages(created.mainConversationId).filter((m) => m.text === input.text).length,
    1,
  );
  await assert.rejects(
    cliOperation(app, { ...named, requestId: 'stale', input: { ...input, revision: 'changed' } }),
    /接收方/,
  );
});

test('backup CLI returns a durable receipt instead of holding the transport open', async (t) => {
  const { cliRequest } = await import('../apps/server/cli-rpc.ts');
  const app = await setup(t);
  await app.plugins.enable('backup');
  app.store.set('backup.config', { directory: await temporary(t), packed: true, keep: 1 });
  const request = { name: 'backup run', input: {}, requestId: 'receipt', confirm: true };
  assert.equal((await cliOperation(app, request)).state, 'accepted');
  let status;
  for (let n = 0; n < 100; n++) {
    status = await cliRequest(app, 'request.status', { requestId: 'receipt' });
    if (status.state !== 'accepted') break;
    await new Promise((r) => setTimeout(r, 80));
  }
  assert.equal(status.state, 'completed');
  assert.equal((await cliOperation(app, request)).directory, status.result.directory);
});

test('independent slots keep their unknown receipt, without blocking or replaying the next day',async t=>{
 const app=await setup(t);
 const owner={id:'demo',permissions:new Set(['scheduler.contribute']),signal:new AbortController().signal};
 let calls=0;
 const run=()=>{calls++;return {}};
 app.capabilities.provide(owner,'scheduler.handlers@1','demo.snapshot','snapshot',run);
 app.capabilities.provide(owner,'scheduler.handlers@1','demo.dispatch','send',run);
 app.capabilities.provide(owner,'scheduler.independent-slots@1','demo.snapshot','snapshot',()=>true);
 for(const provider of ['demo.snapshot','demo.dispatch']){
  const job=app.scheduler.save({id:provider,provider,name:provider,enabled:false,mode:'interval'});
  const key=provider+'.100';
  app.store.put('scheduler-runs',key,{id:key,provider,jobId:job.id,slot:100,state:'unknown'});
  app.store.put('scheduler-jobs',job.id,{...job,enabled:true,nextAt:100,blocked:key});
 }
 app.scheduler.refresh();
 const next=app.scheduler.jobs().find(j=>j.id==='demo.snapshot')!;
 assert(!next.blocked&&next.nextAt!>Date.now());
 assert(app.scheduler.jobs().find(j=>j.id==='demo.dispatch')!.blocked);
 assert.equal((await app.scheduler.execute(next.id,100)).state,'unknown');
 assert.equal(calls,0);
});
