import {useEffect,useRef} from 'react';
import {Icon,Button} from './ui.tsx';
import {t} from './i18n.ts';
import {FeaturePage} from './feature-views.tsx';
import {PageTabs} from './page-header.tsx';
import type { DecisionTarget } from './decision-queue.ts';
import {UnreadDot} from './badges.tsx';

type CenterProps={focus?:DecisionTarget;page:string;data:any;act:any;select:(v:string)=>void;unread:number;pending:number;onClose:()=>void};

export function NotificationCenter({page,data,act,select,unread,pending,onClose,focus}:CenterProps){
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{
   const node=dialog.current!;
   node.showModal();
   return ()=>node.close();
 },[]);
 const items=[
   {id:'approvals',text:'待处理',badge:pending>0?<span className="attention-amount">{pending}</span>:null},
   {id:'notifications',text:'通知',badge:<UnreadDot count={unread}/>},
   ...(data.plugins.some((p:any)=>p.id==='approvals'&&p.enabled)?[{id:'approval-history',text:'处理记录'}]:[])
 ];
 return <dialog ref={dialog} aria-label={t('通知中心')} className="attention-panel"
   onCancel={e=>{e.preventDefault();onClose()}}
   onClick={e=>{if(e.target===dialog.current&&e.clientX<dialog.current.getBoundingClientRect().left)onClose()}}>
   <header><h2>{t('通知中心')}</h2>
     <Button secondary onClick={onClose} aria-label={t('关闭')}><Icon name="close"/></Button>
   </header>
   <PageTabs label="通知中心" items={items} selected={page} prefix="center" controls="center-detail" onSelect={select}/>
   <div className="center-detail" role="tabpanel" id="center-detail" aria-labelledby={'center-'+page} key={page}>
     <FeaturePage focusDecision={focus} page={page} data={data} act={act} setPage={select} embedded />
   </div>
 </dialog>
}