import { useState,useEffect,useRef } from 'react';
import {t} from './i18n.ts';
import {Icon,Button,requestNavigation} from './ui.tsx';
import {CharacterPortrait} from './character-portrait.tsx';
import {CharacterWizard} from './character-wizard.tsx';
import {useApp} from './workbench-context.ts';

export type QuickChoice={id:string;page?:string};
export function CompanionSheet({choice,close}:{choice:QuickChoice;close:()=>void}){
 const {data,act,openSettings,openTask,setPage,editRole,openWorkbench}=useApp();
 const person=data.personas.find((p:any)=>p.id===choice.id);
 const [view,set]=useState(choice.page??'');
 const modal=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const d=modal.current!;d.showModal();return ()=>d.close()},[]);
 const nav=(next:string)=>requestNavigation(()=>set(next));
 const leave=(fn:()=>unknown)=>requestNavigation(()=>{close();fn()});
 const bound=data.inference.defaults?.[choice.id]?.main;
 const model=data.profiles.find((p:any)=>p.id===bound);
 const active=(id:string)=>data.plugins.some((p:any)=>p.id===id&&p.enabled);
 const action=(label:string,icon:string,fn:()=>void,hint?:string)=><button type="button" className="pref-action" onClick={fn}>
   {icon==='personas'?<CharacterPortrait persona={person} className="sample-face"/>:<span className="person-icon"><Icon name={icon}/></span>}<span><b>{t(label)}</b>{hint&&<small>{hint}</small>}</span><Icon name="chevron" size={15}/></button>;
 const route=(target:string)=>leave(()=>new URLSearchParams(location.search).get('window')==='settings'?
  openWorkbench(target,{roleId:person.id}):setPage(target,undefined,undefined,undefined,{roleId:person.id}));
 return <dialog className="task-drawer partner-sheet" ref={modal} aria-label={t('伙伴偏好')} onCancel={e=>{e.preventDefault();requestNavigation(close)}}>
  <div className="quick-head">
    {view&&<button className="icon-button back-echo" title={t('返回伙伴偏好')} aria-label={t('返回伙伴偏好')} onClick={()=>nav('')}><Icon name="arrow"/></button>}
    {person&&<CharacterPortrait persona={person} className="sample-face"/>}
    <strong>{person?.name} · {t('伙伴偏好')}</strong>
    <button type="button" className="icon-button" aria-label={t('关闭')} onClick={()=>requestNavigation(close)}><Icon name="close"/></button>
  </div>
  {person&&(!view?<div className="quick-body">
    {action('资料与回复风格','personas',()=>nav('profile'),t('基本资料'))}
    {action('对话模型','backends',()=>nav('model'),model?.name)}
    {active('avatar')&&action('外观与桌宠','avatar',()=>nav('appearance'),t('显示桌宠')+' · '+t('桌宠大小'))}
    {action('通道与表达','chat',()=>nav('expression'),t('会话通道')+' · '+t('聊天表情'))}
    {action('任务偏好','settings',()=>leave(()=>new URLSearchParams(location.search).get('window')==='settings'?openWorkbench('character-wizard',{roleId:person.id,step:3}):editRole(person,3)),t('工作目录与文件权限'))}
    <Button secondary onClick={()=>new URLSearchParams(location.search).get('window')==='settings'?route('character-wizard'):leave(()=>editRole(person))}>{t('全部伙伴设置')}</Button>
  </div>:<CharacterWizard key={view} compactSection={view} personaId={choice.id} {...{data,act,openSettings,openTask}} onClose={close}
    onComplete={close}/>)}
 </dialog>
}
