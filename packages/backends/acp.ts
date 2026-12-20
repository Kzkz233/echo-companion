import { isAbsolute } from 'node:path';
import { statSync } from 'node:fs';
import { EchoError, invariant, type Backend, type GenerateRequest, type Profile } from '../contracts/index.ts';
import { projectRoot } from './project-root.ts';
import { StdioRpc } from './rpc.ts';

// A configured executable is a separate trust boundary. ACP does not sandbox its internal tools.
export class AcpBackend implements Backend {
  readonly kind = 'acp';
  constructor(private root: string,private bridge?:()=>import('../kernel/tool-access.ts').HarnessMcpProvider|undefined) {}
  capabilities(profile: Profile) {
    return { contextManagement:'host' as const, events:true, steer:false, images:profile.vision, projectTools:true };
  }
  private executable(p:Profile) {
    invariant(isAbsolute(p.command) && statSync(p.command,{throwIfNoEntry:false})?.isFile(),
      'acp_command','请选择已安装的 ACP 程序的绝对路径。');
    return p.command;
  }
  async checkConnection(p:Profile) {
    this.executable(p);
    if (p.cwd) projectRoot(p.cwd,this.root);
    return {kind:this.kind, configured:true, probe:'executable'};
  }
  async generate(r:GenerateRequest) {
    const p = r.profile, command = this.executable(p), auth = r.permissions;
    invariant(r.principal && r.toolPolicy !== 'none' && auth?.acp?.approvals === 'ask' && r.onInteraction,
      'acp_approval','使用外部 ACP 程序需要开启逐次审批。');
    invariant(!auth.readRoots?.length && !auth.writeRoots?.length, 'acp_scope','此工作端仅支持单个工作目录。');
    const cwd = projectRoot(auth.projectDirectory || p.cwd, this.root);
    r.signal.throwIfAborted();
    const readPermissions=auth.echoTools?.filter(name=>name.endsWith('.read')) ?? [];
    const approval = await r.onInteraction({kind:'approval',title:'启动外部 ACP 工作端',
      detail:[p.name,command,cwd,'Echo MCP · '+(readPermissions.join(', ') || '关闭'),'将向外部程序发送本次工作上下文。程序拥有自己的工具和本机权限，Echo 无法限制其内部操作。仅在信任此程序和配置时允许。'].join('\n')},r.signal);
    invariant(approval.decision === 'allow','acp_denied','未授权启动外部工作端。');
    r.signal.throwIfAborted();
    let id = '', text = '', active = false, last = Date.now();
    const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>
      /^(path|pathext|systemroot|windir|comspec|home|homedrive|homepath|userprofile|appdata|localappdata|temp|tmp|lang|systemdrive|programfiles|programdata|username|term)$/i.test(key)));
    const rpc = new StdioRpc(command,p.args,cwd,env,async (method,v)=>{
      invariant(method === 'session/request_permission','acp_unsupported','未开放该客户端能力。');
      if(!active || v?.sessionId !== id || r.signal.aborted || !Array.isArray(v.options))
        return {outcome:{outcome:'cancelled'}};
      const allow = v.options.find((o:any)=>o.kind==='allow_once');
      const deny = v.options.find((o:any)=>o.kind==='reject_once');
      let choice = deny;
      if(allow && r.onInteraction){
        const response = await r.onInteraction({kind:'approval',title:String(v.toolCall?.title || 'ACP').slice(0,400),
          detail:JSON.stringify(v.toolCall ?? {}).slice(0,32000)},r.signal);
        if(response.decision === 'allow') choice = allow;
      }
      last = Date.now();
      return choice && active && !r.signal.aborted
        ? {outcome:{outcome:'selected',optionId:choice.optionId}} : {outcome:{outcome:'cancelled'}};
    });
    const lifetime=new AbortController();
    const unsubscribe=rpc.subscribe((method,v)=>{
      if(method!=='session/update' || !active || v?.sessionId!==id || r.signal.aborted) return;
      last=Date.now();
      const u=v.update, type=u?.sessionUpdate;
      if(type==='agent_message_chunk' && u.content?.type==='text' && typeof u.content.text==='string'){
        text+=u.content.text; r.onDelta?.(u.content.text);
      } else if((type==='tool_call'||type==='tool_call_update') && u.toolCallId){
        r.onItem?.({id:'acp-'+String(u.toolCallId).slice(0,210),kind:'tool',
          ...(u.title ? {title:String(u.title).slice(0,240)} : {}),
          state:u.status==='completed'?'completed':u.status==='failed'?'failed':'running'});
      } else if(type==='plan' && Array.isArray(u.entries)){
        r.onItem?.({id:'acp-plan',kind:'plan',text:u.entries.map((e:any)=>e?.content).join('\n').slice(0,16000)});
      }
    });
    const abort=()=>{
      if(active) rpc.notify('session/cancel',{sessionId:id});
      setTimeout(()=>{if(!rpc.child.killed) rpc.child.kill()},active?450:0).unref();
    };
    r.signal.addEventListener('abort',abort,{once:true});
    try {
      const hello=await rpc.call('initialize',{protocolVersion:1,clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false}});
      invariant(hello?.protocolVersion === 1,'acp_version','工作端不支持 ACP v1。');
      const caps=hello.agentCapabilities;
      const resume=Boolean(r.sessionId);
      invariant(!resume || caps?.loadSession,'acp_resume','工作端未提供载入会话能力，无法安全续跑。');
      const prompt:any[]=[];
      const messages=resume ? r.messages.slice(-1) : r.messages;
      for(const m of messages){
        if(m.text) prompt.push({type:'text',text:(m.role==='user'?'':'['+m.role+'] ')+m.text});
        for(const img of m.images??[]){
          invariant(p.vision && caps?.promptCapabilities?.image, 'acp_image','工作端没有启用图像输入。');
          prompt.push({type:'image',data:img.data,mimeType:img.mimeType});
        }
      }
      r.signal.throwIfAborted();
      const mcp=caps?.mcpCapabilities?.http && readPermissions.length ? this.bridge?.()?.(r.principal,{
        signal:AbortSignal.any([lifetime.signal,r.signal]),readPermissions
      }) : undefined;
      const params={cwd,mcpServers:mcp ? [{name:'echo',type:'http',url:mcp.url,
        headers:[{name:'Authorization',value:'Bearer '+mcp.token}]}] : []};
      const session=resume ? await rpc.call('session/load',{...params,sessionId:r.sessionId})
        : await rpc.call('session/new',params);
      id=r.sessionId ?? session?.sessionId;
      invariant(typeof id==='string' && id.length>0 && id.length<=512,'acp_session','工作端没有返回有效的会话。');
      if(p.model && p.model!=='default') {
        const model=session?.configOptions?.find((item:any)=>item.category==='model');
        if(model) await rpc.call('session/set_config_option',{sessionId:id,configId:model.id,value:p.model});
        else if(session?.models) await rpc.call('session/set_model',{sessionId:id,modelId:p.model});
        else throw new EchoError('acp_model','此工作端未提供模型切换，模型 ID 请使用 default。');
      }
      r.signal.throwIfAborted();
      active=true; last=Date.now(); r.onNativeRun?.(id);
      const done=await rpc.call('session/prompt',{sessionId:id,prompt}, 15*60_000,()=>last);
      r.signal.throwIfAborted();
      if(done?.stopReason!=='end_turn' || !text.trim())
        throw new EchoError('acp_incomplete','外部工作端未完整结束，请先核对工作结果。',true);
      return {text,sessionId:caps?.loadSession ? id : undefined,nativeRunId:id};
    } catch(error) {r.signal.throwIfAborted();throw error;}
    finally {lifetime.abort();active=false;r.signal.removeEventListener('abort',abort);unsubscribe();await rpc.close();}
  }
}
