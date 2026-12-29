import {useApp} from './workbench-context.ts';
import {t} from './i18n.ts';
import {Icon} from './ui.tsx';

export function BatchToggle({active,onChange}:{active:boolean;onChange:(active:boolean)=>void}){
  return <button type="button" className="text-button batch-toggle" aria-pressed={active}
    onClick={()=>onChange(!active)}>{t(active?'完成选择':'批量选择')}</button>
}

/** Draft a task from a reference; source data stays in its own library. */
export function ReaderTask({goal}:{goal:string}){
  const app=useApp();
  if(!app?.beginTask || !app.data.personas.length || !app.data.plugins.some((p:any)=>p.enabled&&p.id==='delegation'))return null;
  return <button className="secondary reader-task" onClick={()=>app.beginTask(undefined,goal)}>
    {t('交给伙伴')}<Icon name="arrow" size={14}/>
  </button>;
}

export function ReaderBack({back}:{back:()=>void}){
  return <button type="button" className="text-button reader-back" onClick={back}>
    <Icon name="arrow" size={15}/>{t('返回列表')}
  </button>
}
