import {useState,useEffect} from 'react';
import {rpc} from './client.ts';
import {t} from './i18n.ts';
import {useConfirm} from './ui.tsx';
type Grant = {
  permission: string;
  scope: string;
  mainOnly?:boolean;
  owners: string[];
  tools: string[];
  external?: { serverId: string; server: string; tool: string; available: boolean };
};
export function grantAction(permission: string) {
  if(permission==='mail.attachments')return t('下载邮件附件');
  if (permission === 'persona.expression.write') return t('调整渠道表达');
  if (permission === 'persona.identity.propose') return t('提议修改长期人设');
  if (permission.endsWith('.task-edit')) return t('调整已有任务');
  if (permission.endsWith('.read')) return t('读取');
  if (permission.endsWith('.write')) return t('修改');
  if (permission.endsWith('.interact')) return t('交互操作');
  if (permission.endsWith('.import')) return t('导入');
  return t('调用');
}


type Policy = {revision:number;enabled:string[];disabled:string[]};
export function ApplicationTools({catalog,policy,plugins,personas}:{personas:{id:string;name:string}[];catalog:Grant[];policy:Policy;plugins:{id:string;name:string}[]}) {
  const [saved,setSaved]=useState(policy);
  const [query,setQuery]=useState('');
  const [issue,error]=useState('');
  const [busy,setBusy]=useState(false);
  const confirm=useConfirm();
  const current=saved.revision>policy.revision?saved:policy;
  const [personaId,choose]=useState('');
  const [explanation,setExplanation]=useState<{active:boolean;granted:string[];direct:string[];delegated:string[];delegation:boolean}>();
  useEffect(()=>{
    let live=true;setExplanation(undefined);
    if(personaId)void rpc('tools.explain',{personaId}).then(result=>{if(live)setExplanation(result)})
      .catch(e=>{if(live)error(e.message)});
    return ()=>{live=false};
  },[personaId,current.revision]);
  const explain=(row:Grant)=>{
    if(!explanation)return '';
    if(!explanation.active)return t('伙伴已停用');
    if(row.external?.available===false)return t('服务未连接');
    if(row.tools.some(name=>explanation.direct.includes(name)))return t('主会话工具范围内');
    if(explanation.delegation&&explanation.delegated.includes(row.permission)&&!row.mainOnly)return t('新任务默认可用');
    return t(explanation.granted.includes(row.permission)?'已授权，需符合任务条件':'未授权');
  };
  const rows=catalog.map(row=>({...row,title:row.external?row.external.server+' · '+row.external.tool:
    row.owners.map(id=>t(plugins.find(p=>p.id===id)?.name??id)).join(' / ')+' · '+grantAction(row.permission)}))
    .filter(row=>[row.title,...row.tools,row.permission].join(' ').toLowerCase().includes(query.toLowerCase().trim()))
    .sort((a,b)=>a.title.localeCompare(b.title));
  async function update(row:Grant&{title:string}, mode:string){
    if(mode!=='disabled'&&!await confirm({title:row.title,description:t('此更改会影响所有伙伴。已有任务的范围不会扩大。')}))return;
    setBusy(true);error('');
    try {setSaved(await rpc<Policy>('tools.configure',{revision:current.revision,permission:row.permission,mode}));}
    catch(e){error((e as Error).message)}finally{setBusy(false)}
  }
  return <div className="stack">
    <header className="page-heading"><h1>{t('应用工具')}</h1></header>
    <section className="card stack">
    <p className="muted">{t('默认保留已有设置。新伙伴可查询个人资料和知识、安排任务。开启后所有伙伴可用，具体操作仍须符合工作目录和审批设置。')}</p>
    <label className="field"><span>{t('核对伙伴的工具范围')}</span>
      <select value={personaId} onChange={e=>choose(e.target.value)}>
        <option value="">{t('应用默认')}</option>
        {personas.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
    <input type="search" placeholder={t('查找工具')} aria-label={t('查找工具')} value={query} onChange={e=>setQuery(e.target.value)} />
    {issue&&<p role="alert">{issue}</p>}
    {rows.map(row=><label key={row.permission} className="role-tool-grant">
      <span title={row.tools.join(' · ')}>{row.title}{explanation&&<small>{explain(row)}</small>}{query.trim()&&<small>{row.tools.join(' · ')}</small>}</span>
      {!personaId&&<select aria-label={row.title} disabled={busy||row.external?.available===false}
        value={current.enabled.includes(row.permission)?'enabled':current.disabled.includes(row.permission)?'disabled':'default'}
        onChange={e=>void update(row,e.target.value)}>
        <option value="default">{t('默认')}</option>
        <option value="enabled">{t('开启')}</option>
        <option value="disabled">{t('关闭')}</option>
      </select>}
    </label>)}
    </section>
  </div>;
}
