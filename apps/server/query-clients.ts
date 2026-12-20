import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { id, invariant } from '../../packages/contracts/index.ts';
import { echoToolPermissions } from '../../packages/kernel/tool-access.ts';
import { lookupInput } from '../../packages/orchestration/coordinator.ts';
import type { Application } from './application.ts';

const namespace = 'query-clients';
const digest = (key:string)=>createHash('sha256').update(key).digest('hex');
type Grant = { id:string; label:string; personaId:string; conversationId:string; createdAt:string;
  topics:string[]; signature:string };
const input = z.object({label:z.string().trim().min(1).max(80),personaId:id,topics:z.array(z.string().min(1).max(720)).min(1).max(30)});
function access(app:Application, personaId:string) {
  const conversationId = app.store.document<{mainConversationId:string}>('characters',personaId)?.mainConversationId;
  if (!conversationId) return;
  const identity = {personaId,conversationId};
  const caller = {kind:'mcp' as const,...identity,permissions:echoToolPermissions(app.store,false,identity,app.plugins.characterPermissions())};
  const ceiling=echoToolPermissions(app.store,true);
  if(!app.registry.list(caller,true).some(op=>op.name==='delegation.lookup'))return;
  const options = app.coordinator.topics(caller)
    .filter(item=>ceiling.has(item.permission) && caller.permissions.has(item.permission))
    .map(item=>({...item,key:[item.owner,item.operation,item.topic,item.permission].join('/')}));
  return {caller,options};
}
export function clientAccess(app:Application, bearer:string) {
  if(!/^ecq_[0-9a-f-]{36}\.[\w-]{43}$/.test(bearer))return;
  const grant=app.store.document<Grant>(namespace,bearer.slice(4,40));
  if(!grant || grant.signature!==digest(bearer))return;
  const current=access(app,grant.personaId);
  if(!current || current.caller.conversationId!==grant.conversationId)return;
  const options=current.options.filter(item=>grant.topics.includes(item.key));
  if (!options.length)return;
  return {options,async run(payload:unknown) {
    const v=lookupInput.parse(payload);
    const enabled=()=>clientAccess(app,bearer)?.options.some(o=>o.topic===v.topic);
    invariant(enabled(),'permission_denied','该查询未授权。');
    const result=await app.registry.call('delegation.lookup',v,current.caller);
    invariant(enabled(),'permission_denied','授权已撤销。');
    return result;
  }};
}

export function installClientManagement(app:Application) {
  const register=(name:string,schema:z.ZodType,run:(v:any)=>unknown)=>app.registry.register({
    name:'queryClients.'+name,owner:'core',permission:'system.write', mcp:false,description:'管理只读 MCP 客户端',
    input:schema, output:z.unknown(),run:(v,c)=>{
      invariant(c.kind==='ui'||c.kind==='internal','permission_denied','请在设置中管理授权。');
      return run(v);
    }
  });
  register('list',z.object({personaId:id.optional()}),({personaId})=>({
    options:personaId ? access(app,personaId)?.options??[]:[],
    clients:app.store.documents<Grant>(namespace).map(({signature,...row})=>({...row,
      active:access(app,row.personaId)?.options.filter(o=>row.topics.includes(o.key)).map(o=>o.topic)??[]})),
  }));
  register('create',input,({personaId,label,topics}:z.infer<typeof input>)=>{
    const current=access(app,personaId);
    invariant(current && topics.every(key=>current.options.some(o=>o.key===key)),'permission_denied','该范围不可授权。');
    const id=randomUUID(),token='ecq_'+id+'.'+randomBytes(32).toString('base64url');
    app.store.put(namespace,id,{id,label,personaId,conversationId:current.caller.conversationId,
      topics,createdAt:new Date().toISOString(),signature:digest(token)} satisfies Grant);
    return {id,token};
  });
  register('revoke',z.object({id:z.string().uuid()}),({id})=>{app.store.remove(namespace,id);return {revoked:true};});
}
