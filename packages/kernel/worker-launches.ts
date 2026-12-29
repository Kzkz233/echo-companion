import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { id, invariant, type Profile, type GenerateRequest } from '../contracts/index.ts';
import type { Router } from './router.ts';
import {connectionSchema,type Connection} from '../contracts/inference.ts';
import type { Registry, Caller } from './registry.ts';

export type InstalledWorker=(p:Profile,program:string)=>boolean|Promise<boolean>;
export type LaunchResolver = (profile: Profile) => Promise<{ command: string; args: string[] }>;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const resolveProgram: LaunchResolver = async (p) => {
  if (isAbsolute(p.command)) return { command: p.command, args: p.args };
  invariant(!/[\\/]/.test(p.command), 'worker_path', '请选择工作端程序的绝对路径。');
  const name =
    process.platform === 'win32' && !/\.exe$/i.test(p.command) ? p.command + '.exe' : p.command;
  const candidate = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(isAbsolute)
    .map((dir) => join(dir, name))
    .find((file) => existsSync(file));
  invariant(candidate, 'worker_missing', '未找到工作端程序，请检查安装位置。');
  return { command: candidate, args: p.args };
};

// Local approval covers a saved launch configuration, not the models using it.
// It never travels in portable data, model profiles or a plugin's task settings.
export class WorkerLaunches {
  private file: string;
  private approved = new Map<string, string>();
  private installed=new Map<string,InstalledWorker>();
  private resolvers = new Map<string, LaunchResolver>();
  constructor(
    root: string,
    private router: Router,
  ) {
    this.file = join(root, 'credentials', 'worker-launches.json');
    if (existsSync(this.file)) {
      const saved = z
        .record(id, z.string().regex(/^(?:manual:)?[a-f0-9]{64}$/))
        .parse(JSON.parse(readFileSync(this.file, 'utf8')));
      this.approved = new Map(Object.entries(saved));
    }
  }
  attach(kind: string, resolve: LaunchResolver = resolveProgram, installed?:InstalledWorker) {
    if(installed)this.installed.set(kind,installed);
    this.resolvers.set(kind, resolve);
    return () => {
      this.installed.delete(kind);
      this.resolvers.delete(kind);
    };
  }
  private save(key: string, value?: string) {
    const next = new Map(this.approved);
    if (value) next.set(key, value);
    else if (!next.delete(key)) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + '.' + randomUUID();
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(next)), { mode: 0o600, flag: 'wx' });
    try { renameSync(tmp, this.file); }
    catch (error) { rmSync(tmp,{force:true}); throw error; }
    this.approved = next;
  }
  revoke(key: string) {
    this.save(key);
  }
  private async describe(p: Profile) {
    const resolver = this.resolvers.get(p.kind);
    invariant(resolver, 'worker_unavailable', '工作端未启用。');
    const target = await resolver(p);
    const program = await realpath(target.command);
    invariant((await stat(program)).isFile(), 'worker_path', '请选择工作端程序文件。');
    const cwd = p.cwd ? await realpath(p.cwd) : '';
    const revision = digest([
      p.adapterId,
      p.connectionId,
      p.kind,
      p.command,
      p.args,
      p.cwd,
      p.endpoint,
      p.api,
      p.provider,
      program,
      target.args,
      cwd,
    ]);
    const approved = p.connectionId && this.approved.get(p.connectionId);
    return {
      program,
      args: p.args,
      revision,
      manual:approved?.startsWith('manual:')??false,
      mode: approved === revision ? 'trusted' as const : approved==='manual:'+revision?'manual' as const:approved?'changed' as const:'unconfigured' as const,
      cwd,
    };
  }
  // Only on an in-place upgrade from before explicit launch choices. A prior
  // opt-out left a local file (even when empty). Never count runs inherited
  // from a backup as evidence that this machine has used the program.
  async migrateInstalled() {
    const marker='workers.localSetup.v1', store=this.router.store;
    if(store.get(marker,false))return;
    const restored=store.get<{at?:string}|null>('restore.info',null);
    if(!existsSync(this.file) && (!restored || restored.at && Number.isFinite(Date.parse(restored.at)))){
      const since=restored ? new Date(restored.at!).toISOString() : '';
      const used=store.db.prepare("SELECT 1 FROM runs WHERE json_extract(data,'$.profileId')=? AND json_extract(data,'$.state')='succeeded' AND json_extract(data,'$.createdAt')>? LIMIT 1");
      for(const c of this.router.inference.connections().filter(c=>c.deployment==='harness')){
        try{
          const p=this.router.inference.connectionProfile(c.id),match=this.installed.get(p.kind);
          if(!match||p.cwd)continue;
          if(!this.router.inference.models().some(m=>m.connectionId===c.id&&used.get(m.id,since)))continue;
          const info=await this.saved(c.id);
          if(info.mode==='unconfigured' && await match(p,info.program))this.save(c.id,info.revision);
        }catch{
          // An unavailable program remains unconfigured. No retry on later installs.
        }
      }
    }
    store.set(marker,true);
  }
  async preview(connection: Connection) {
    const normalized=this.router.inference.normalizeConnection(connection);
    const profile=this.router.inference.previewConnection(normalized);
    invariant(this.router.inference.adapter(profile.adapterId!).workerOnly,'worker_type','请选择工作端连接。');
    return this.describe(profile);
  }
  async connect(connection: Connection, choice:{revision:string;automatic:boolean},caller:Caller) {
    invariant(caller.kind==='ui'&&!caller.pluginId,'worker_ui','请在工作端设置中管理启动方式。');
    const prior=this.approved.get(connection.id);
    const before=await this.preview(connection);
    invariant(before.revision===choice.revision,'worker_changed','工作端配置已改变，请重新确认。');
    return this.router.inference.saveConnection(connection,saved=>{
      invariant(this.approved.get(saved.id)===prior,'worker_changed','工作端配置已改变，请重新确认。');
      this.save(saved.id,choice.automatic?before.revision:'manual:'+before.revision);
    });
  }
  async needsSetup(executionProfileId?:string) {
    if (!executionProfileId) return false;
    return (await this.readiness([{executionProfileId,enabled:true}])).has(executionProfileId);
  }
  async readiness(items: Pick<import('./automation.ts').AutomationItem,'executionProfileId'|'enabled'>[]) {
    const issues=new Map<string,NonNullable<import('./automation.ts').AutomationItem['launchIssue']>>();
    const grouped=new Map<string,Set<string>>();
    for(const item of items){
      const id=item.executionProfileId;
      if(!id||!item.enabled)continue;
      const model=this.router.store.document<{connectionId:string}>('profiles',id);
      if(!model) {issues.set(id,'missing');continue}
      const connection=this.router.store.document<Connection>('connections',model.connectionId);
      if(!connection){issues.set(id,'missing');continue}
      if(connection.deployment!=='harness')continue;
      const ids=grouped.get(connection.id)??new Set<string>();
      ids.add(id);grouped.set(connection.id,ids);
    }
    await Promise.all([...grouped].map(async ([key,ids])=>{
      const mode=await this.saved(key).then(i=>i.mode,()=> 'missing' as const);
      if(mode!=='trusted')for(const id of ids)issues.set(id,mode);
    }));
    return issues;
  }
  // Only an explicit local action can start a host for discovery. A probe never
  // creates a grant, and cannot silently run a substituted command.
  async probe(profile: Profile, caller: Caller) {
    if (!this.router.inference.adapter(profile.adapterId!).workerOnly) return;
    invariant(!caller.pluginId&&caller.kind==='ui','worker_ui','请在工作端设置中检查连接。');
    invariant(profile.connectionId,'worker_missing','请先保存工作端连接。');
    const info=await this.saved(profile.connectionId);
    invariant(info.mode!=='unconfigured','worker_setup','请先在工作端设置中确认启动方式。');
    invariant(info.mode!=='changed' && (await this.describe(profile)).revision===info.revision,
      'worker_changed','工作端配置已改变，请重新确认。');
  }
  async saved(key: string) {
    const profile = this.router.inference.connectionProfile(key);
    const value = await this.describe(profile);
    const current = this.router.inference.connectionProfile(key);
    invariant(
      JSON.stringify(profile) === JSON.stringify(current),
      'worker_changed',
      '工作端配置已改变，请重新确认。',
    );
    return value;
  }
  register(registry: Registry) {
    const ui = (c: Caller) =>
      invariant(c.kind === 'ui'&&!c.pluginId, 'worker_ui', '请在工作端设置中管理启动方式。');
    registry.register({
      name:'workers.previewLaunch',owner:'core',description:'核对将要接入的本机工作端',agentTool:false,
      input:connectionSchema,permission:'system.write',output:z.unknown(),
      run:(v,c)=>{ui(c);return this.preview(v)}
    });
    registry.register({
      name: 'workers.launchInfo',
      description: '查看工作端启动方式',
      agentTool: false,
      owner: 'core',
      input: z.strictObject({ id }),
      permission: 'system.read',
      output: z.unknown(),
      run: async (v, c) => {
        ui(c);
        return this.saved(v.id);
      },
    });
    registry.register({
      name: 'workers.launchTrust',
      description: '仅在本机信任此启动配置',
      agentTool: false,
      owner: 'core',
      input: z.strictObject({ id, trust: z.boolean(), revision: z.string().length(64) }),
      permission: 'system.write',
      output: z.unknown(),
      run: async (v, c) => {
        ui(c);
        const info = await this.saved(v.id);
        invariant(v.revision===info.revision,'worker_changed','工作端配置已改变，请重新确认。');
        this.save(v.id,v.trust?info.revision:'manual:'+info.revision);
        this.router.events.emit('connections.changed', {});
        return { trusted: v.trust };
      },
    });
  }
  async authorize(request: GenerateRequest) {
    const { profile: p, signal } = request;
    signal.throwIfAborted();
    const info = await this.describe(p);
    signal.throwIfAborted();
    if (info.mode === 'trusted') return;
    const work=request.principal && this.router.store.document<import('../contracts/work.ts').WorkAuthority>('work-authorities',request.principal.conversationId);
    invariant(!work?.active,'worker_setup','此任务需要自动启动工作端，请在工作端设置中确认启动方式。');
    invariant(
      request.onInteraction,
      'worker_approval',
      '工作端需要逐次审批，请在工作端设置中确认启动方式。',
    );
    const detail = [
      p.name,
      info.program,
      JSON.stringify(p.args),
      request.permissions?.projectDirectory || info.cwd,
      '自动启动仅适用于本机的此连接。文件、终端和工具操作仍按其各自权限处理。',
    ]
      .filter(Boolean)
      .join('\n');
    const answer = await request.onInteraction(
      {
        kind:'approval', title:'本次启动 · '+p.name,
        detail:detail.slice(0,32000),canAllow:detail.length<=32000,
      },signal);
    signal.throwIfAborted();
    invariant(
      answer.decision === 'allow' && detail.length <= 32000,
      'worker_denied',
      '未授权启动外部工作端。',
    );
    invariant(
      (await this.describe(p)).revision === info.revision,
      'worker_changed',
      '工作端配置已改变，请重新确认。',
    );
  }
}
