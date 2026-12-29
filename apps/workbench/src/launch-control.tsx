import { useEffect,useState } from 'react';
import { t } from './i18n.ts';
import { rpc } from './client.ts';
import { useConfirm } from './ui.tsx';
import { useApp } from './workbench-context.ts';

type Info={mode:'trusted'|'changed'|'unconfigured'|'manual';revision:string;program:string;args:string[];cwd:string};
function LaunchDetails({info,name}:{info:Info;name:string}) {
  return <><strong>{name}</strong>
    <p>{t('允许本机已安排的任务和委派自动启动此连接。文件、终端和发送权限不变。')}</p>
    <code dir="ltr">{info.program}</code>
    {!!info.args.length&&<code dir="ltr">{JSON.stringify(info.args)}</code>}
    {!!info.cwd&&<code dir="ltr">{info.cwd}</code>}
  </>;
}
export async function confirmLaunch(connection:{id:string;name:string},confirm:ReturnType<typeof useConfirm>,automatic=true){
  const info=await rpc<Info>('workers.previewLaunch',connection);
  if(info.mode==='trusted'&&automatic)return {automatic:true,revision:info.revision};
  if(info.mode==='manual'&&!automatic)return {automatic:false,revision:info.revision};
  const accepted=await confirm({
    title:t(automatic?'接入并允许自动启动？':'仅在手动确认后启动？'),
    description:automatic?<LaunchDetails info={info} name={connection.name}/>:<><strong>{connection.name}</strong><p>{t('此连接的自动任务将无法独立运行。')}</p><code>{info.program}</code></>,
    confirmLabel:t(automatic?'接入并自动启动':'仅手动启动')
  });
  return accepted ? {revision:info.revision,automatic} : false;
}

// The task draft never owns a machine-wide launch setting.
export function LaunchControl({connection,readOnly=false}:{connection:{id:string;name:string};readOnly?:boolean}){
  const [info,setInfo]=useState<Info>(),[error,fail]=useState(''),[busy,setBusy]=useState(false);
  const confirm=useConfirm();
  const app=useApp();
  const id=connection.id;
  useEffect(()=>{
    setInfo(undefined);
    fail('');
    let active=true,seq=0;
    const load=async()=>{
      const ticket=++seq;
      try{
        const v=await rpc<Info>('workers.launchInfo',{id});
        if(active&&ticket===seq){setInfo(v);fail('')}
      }catch(e){if(active&&ticket===seq){setInfo(undefined);fail((e as Error).message)}}
    };
    const changed=(e:Event)=>{if(/^(connection|connections|plugins)\./.test((e as CustomEvent).detail.type))void load()};
    void load();
    window.addEventListener('echo-event',changed);
    return ()=>{active=false;window.removeEventListener('echo-event',changed)}
  },[id]);
  async function toggle(trust:boolean){
    if(!info||busy)return;
    setBusy(true);fail('');
    try{
      if(!await confirm({
        title:t(trust?'允许自动启动此工作端？':'改为仅手动启动？'),
        description:trust?<LaunchDetails info={info} name={connection.name}/>:<><strong>{connection.name}</strong><p>{t('此连接的自动任务将无法独立运行。')}</p><code>{info.program}</code><code>{JSON.stringify(info.args)}</code></>,
        confirmLabel:t(trust?'允许自动启动':'仅手动启动')
      }))return;
      await rpc('workers.launchTrust',{id,revision:info.revision,trust});
      setInfo(await rpc<Info>('workers.launchInfo',{id}));
    }catch(e){fail((e as Error).message)}finally{setBusy(false)}
  }
  return <div className="worker-launch-control">
    {info&&<span>{t(info.mode==='trusted'?'已允许自动启动':info.mode==='manual'?'仅手动启动':info.mode==='changed'?'启动配置已改变':'尚未设置启动方式')}</span>}
    {error&&<small role="alert">{error}</small>}
    {readOnly? (info?.mode!=='trusted'&&(info||error)&&<>
      <small>{t('需先设置工作端，计划才能自动执行。')}</small>
      <button type="button" className="text-button" onClick={()=>app?.openSettings('workers')}>{t('打开工作端设置')}</button>
    </>) : info&&<>
      {info.mode!=='trusted'&&<button type="button" className="text-button" disabled={busy} onClick={()=>void toggle(true)}>{t('允许自动启动')}</button>}
      {info.mode!=='manual'&&<button type="button" className="text-button" disabled={busy} onClick={()=>void toggle(false)}>{t('仅手动启动')}</button>}
    </>}
  </div>
}
