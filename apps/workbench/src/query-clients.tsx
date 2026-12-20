import { useEffect, useState } from 'react';
import { rpc, queryEndpoint } from './client.ts';
import { t } from './i18n.ts';
import { Button } from './ui.tsx';

export function QueryClients({data}:any) {
  const [personaId,select]=useState(''),[label,name]=useState('');
  const [topics,choose]=useState<string[]>([]);
  const [token,show]=useState(''),[error,warn]=useState('');
  const [revision,refresh]=useState(0),[view,setView]=useState<any>();
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    let active=true;
    setView(undefined);
    rpc('queryClients.list',personaId?{personaId}:{}).then(result=>{if(active)setView(result)})
      .catch(e=>{if(active)warn(e.message)});
    return ()=>{active=false};
  },[personaId,revision]);
  const edit=async (id?:string)=>{
    setBusy(true);warn('');show('');
    try{
      if(id) await rpc('queryClients.revoke',{id});
      else {
        const result=await rpc('queryClients.create',{personaId,label,topics});
        show(result.token);name('');choose([]);
      }
      refresh(r=>r+1);
    }catch(e){warn((e as Error).message)}
    finally{setBusy(false)}
  };
  const roles=data.personas.filter((p:any)=>data.characters.some((c:any)=>c.id===p.id));
  return <>
    <div className="page-title"><h1>{t('授权客户端')}</h1></div>
    <p className="muted">{t('允许本机 MCP 客户端查询指定伙伴的数据。授权只读，受应用和伙伴权限共同限制。')}</p>
    <p><code>{queryEndpoint()}</code></p>
    <fieldset disabled={busy} className="card form-grid">
      <label className="field"><span>{t('伙伴')}</span><select value={personaId} onChange={e=>{select(e.target.value);choose([]);show('')}}>
        <option value="">{t('选择伙伴')}</option>
        {roles.map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
      <label className="field"><span>{t('客户端名称')}</span><input value={label} maxLength={80} onChange={e=>name(e.target.value)} /></label>
      {personaId && view && !view.options.length && <p className="muted">{t('没有共同授权的查询，请检查委派和 MCP 读取权限。')}</p>}
      {view?.options.map((o:any)=><label key={o.key}><input type="checkbox" checked={topics.includes(o.key)}
        onChange={e=>choose(e.target.checked?[...topics,o.key]:topics.filter(k=>k!==o.key))} /> {o.topic} · {t(o.description)}</label>)}
      <Button disabled={!label.trim()||!topics.length||!view} onClick={()=>edit()}>{t('创建只读授权')}</Button>
    </fieldset>
    {token && <label className="field"><span>{t('令牌只显示一次，请保存到客户端。')}</span><input readOnly value={token} onFocus={e=>e.target.select()} />
      <Button secondary onClick={()=>show('')}>{t('关闭')}</Button></label>}
    {error && <p className="warning" role="alert">{error}</p>}
    {view?.clients.map((c:any)=><div className="card row wrap" key={c.id}>
      <strong>{c.label}</strong><span>{roles.find((p:any)=>p.id===c.personaId)?.name ?? c.personaId} · {c.active.join(' · ') || t('当前不可用')}</span>
      <Button secondary disabled={busy} onClick={()=>edit(c.id)}>{t('撤销授权')}</Button>
    </div>)}
  </>;
}
