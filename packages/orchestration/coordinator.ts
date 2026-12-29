import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { id, invariant, type AgentPrincipal } from '../contracts/index.ts';
import type { Caller, Operation, Registry } from '../kernel/registry.ts';
import type { Store } from '../kernel/store.ts';
import { echoToolPermissions } from '../kernel/tool-access.ts';

// Host controlled. A plugin cannot declare its own tool to be a supervisor operation.
const control = new Map<string, string>([
  ['role.capabilities','core'], ['automation.manage','core'],
  ['persona.expression','persona'], ['persona.proposeIdentity','persona'],
  ...['request','schedule','status','review','cancel','resume','lookup','steer']
    .map(name => ['delegation.'+name, 'delegation'] as [string,string]),
]);
export const lookupInput = z.object({
  topic: id.describe('Use an authorized lookup topic from the delegation guide.'),
  query: z.string().trim().min(1).max(2000).optional(),
  from: z.iso.date().optional(), to: z.iso.date().optional(),
}).strict();
export type Lookup = z.infer<typeof lookupInput>;
export type ShortQuery = {
  /** Stable, domain-specific topic. Input is built by the owner, never a free-form tool call. */
  topic: string; description: string;
  arguments: (request: Lookup, identity: AgentPrincipal) => unknown;
};

export function coordinator(store: Store, principal?: Partial<AgentPrincipal>) {
  if (!principal?.conversationId || !principal.personaId) return false;
  const c = store.conversation(principal.conversationId);
  return !!c && c.personaId === principal.personaId && (c.kind === 'main' ||
    store.document<{ mainConversationId: string }>('characters', principal.personaId)?.mainConversationId === c.id);
}

export function installCoordinator(store: Store, registry: Registry, current: () => Set<string>,
  policy: (id: string) => {autonomous: boolean; toolPermissions: string[]}) {
  const issued = new WeakMap<Caller, Operation>();
  const primary = (c: Caller) => c.kind === 'agent' && coordinator(store,c);
  registry.setAgentPolicy(primary, (op,c) => {
    if (c.kind !== 'agent' || !c.conversationId) return true;
    const session=store.conversation(c.conversationId);
    if (!session || session.personaId!==c.personaId) return false;
    if (!primary(c)) return !op.mainOnly;
    if (issued.get(c) === op) return true;
    if (store.document('characters',c.personaId!) &&
        !echoToolPermissions(store,false,{personaId:c.personaId!,conversationId:c.conversationId},current()).has(op.permission)) return false;
    return op.agentTool && control.get(op.name) === op.owner;
  });
  function authorized(c: Caller) {
    if (!primary(c)) return [];
    const access=policy(c.personaId!);
    if(!access.autonomous)return [];
    const grants=echoToolPermissions(store,false,{personaId:c.personaId!,conversationId:c.conversationId!},current());
    if (!grants.has('delegation.read')) return [];
    return registry.list({kind:'internal',permissions:new Set(['*'])},true)
      .filter(op=>op.shortQuery && !op.mainOnly && op.permission.endsWith('.read') &&
        grants.has(op.permission) && access.toolPermissions.includes(op.permission) &&
        (!op.offerToAgent || op.offerToAgent(c)));
  }
  const operation: Operation = {
    name:'delegation.lookup', owner:'delegation', description:'委派一次插件声明的只读短任务，直接返回查询结果。用 role_capabilities 查看可选 topic。日程需要 from 和 to，检索需要 query。',
    roleOnly:true,mainOnly:true,agentTool:true,permission:'delegation.read', input:lookupInput,output:z.unknown(),
    offerToAgent:c=>authorized(c).length>0,
    async run(v:Lookup,c,signal){
      const matches=authorized(c).filter(op=>op.shortQuery?.topic===v.topic);
      invariant(matches.length===1 && c.permissions.has(matches[0].permission),'lookup_denied','该查询未获授权或当前不可用。');
      const op=matches[0], identity={personaId:c.personaId!,conversationId:c.conversationId!};
      const task:Caller={...identity,kind:'agent',permissions:new Set([op.permission])};
      const args=op.shortQuery!.arguments(v,identity);
      const key=randomUUID(), data={id:key, ...identity,owner:op.owner,topic:v.topic,createdAt:new Date().toISOString()};
      store.saveReceipt(key,{...data,state:'running'});
      issued.set(task,op);
      try {
        const result=await registry.call(op.name,args,task,signal);
        invariant(authorized(c).includes(op),'lookup_denied','授权已变更。');
        store.saveReceipt(key,{...data,state:'completed',finishedAt:new Date().toISOString()});
        return {requestId:key,result};
      } catch(err){
        store.saveReceipt(key,{...data,state:'failed',finishedAt:new Date().toISOString()});
        throw err;
      } finally {issued.delete(task)}
    },
  };
  return {operation,topics:(c:Caller)=>authorized(c).map(op=>({topic:op.shortQuery!.topic,description:op.shortQuery!.description,permission:op.permission,operation:op.name,owner:op.owner}))};
}
