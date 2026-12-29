import {hasNextRun} from '../../../packages/contracts/automation-progress.ts';
import {useEffect,useState} from 'react';
import {useApp} from './workbench-context.ts';
import {CharacterPortrait} from './character-portrait.tsx';
import {boardTitle,companionStatus,inSection} from './companion-activity.ts';
import {useWorkBoard} from './use-work-board.ts';
import {AppTime,useMessageNow} from './message-time.tsx';
import {ConversationInteractions} from './host-interactions.tsx';
import {t} from './i18n.ts';
import {Icon,Button} from './ui.tsx';
import {rpc} from './client.ts';
import type {DecisionQueue} from './decision-queue.ts';

type Partner={id:string;name:string;portrait?:string};
type Entry={id:string;start?:string;title:string;state:string};
const portraits=new Map<string,Promise<string>>();
function bundledPortrait(id:string){
 const loaded=portraits.get(id);
 if(loaded)return loaded;
 const pending=fetch('/assets/starter-characters/'+id+'/portrait.webp')
   .then(r=>{if(!r.ok)throw Error();return r.blob()})
   .then(blob=>new Promise<string>((resolve,reject)=>{
     const reader=new FileReader();
     reader.onload=()=>resolve(String(reader.result));
     reader.onerror=()=>reject(reader.error);
     reader.readAsDataURL(blob);
   })).catch(()=>{portraits.delete(id);return ''});
 portraits.set(id,pending);
 return pending;
}
function HomePortrait({art,person}:{art:string;person:Partner}){
 const [original,remember]=useState('');
 useEffect(()=>{
   if(!art)return;
   let current=true;
   void bundledPortrait(art).then(uri=>{if(current)remember(uri)});
   return ()=>{current=false};
 },[art]);
 if(art&&original&&original===person.portrait)
   return <img className="today-art" alt="" src={'/assets/starter-characters/'+art+'/full.webp'}/>;
 return <CharacterPortrait persona={person} className="today-portrait"/>;
}
function useNextEvent(enabled:boolean,now:Date){
 const [entries,set]=useState<Entry[]>([]);
 useEffect(()=>{
   if(!enabled)return;
   let seq=0;
   const load=async()=>{const ticket=++seq;const list=await rpc<Entry[]>('agenda.list');if(ticket===seq)set(list)};
   const listener=(e:Event)=>{if((e as CustomEvent).detail?.type==='agenda.updated')void load().catch(()=>{})};
   void load().catch(()=>{});window.addEventListener('echo-event',listener);
   return ()=>{seq++;window.removeEventListener('echo-event',listener)};
 },[enabled]);
 return enabled&&entries.filter(e=>e.state==='open'&&e.start&&Date.parse(e.start)>=+now).sort((a,b)=>a.start!.localeCompare(b.start!))[0];
}
export function Overview(){
 const {data,act,openRole,openCompanionTask,openCenter,decisions,setPage,beginTask}=useApp();
 const {rows,issue,ready}=useWorkBoard();
 const people=(data.personas as Partner[]).filter(p=>data.characterActivities[p.id]?.enabled!==false);
 const now=useMessageNow();
 const event=useNextEvent(data.plugins.some((p:any)=>p.enabled&&p.id==='agenda'),now);
 const requests=(decisions as DecisionQueue).requests;
 const active=rows.filter(row=>inSection(row,'active')&&!row.waiting);
 const planned=rows.filter(r=>r.personaId&&hasNextRun(r.item)&&r.item?.nextAt&&r.item.nextAt>+now&&!inSection(r,'active'))
   .sort((a,b)=>a.item!.nextAt!-b.item!.nextAt!);
 const upcoming=[...planned.map(row=>({row,at:row.item!.nextAt!})),...(event?[{row:undefined,at:Date.parse(event.start!)}]:[])].sort((a,b)=>a.at-b.at);
 const lines=[...active.map(row=>({row,at:0})),...upcoming].slice(0,6);
 return <div className="echo-home">
 {issue&&<p role="status">{t('部分动态暂时不可用')}</p>}
 {requests.slice(0,2).map(r=>{
   const p=people.find(v=>v.id===r.personaId);
   return <section className="today-decision" key={r.key}>
    {p&&<CharacterPortrait persona={p} className="board-avatar"/>}
    <div><strong>{p?.name??'Echo'} · {t(r.status)}</strong>
    {'conversationId' in r.target&&r.status==='等待回答'?<ConversationInteractions id={r.target.conversationId} focusId={r.target.interactionId} single act={act}/>:
      <div className="row between"><span>{r.title}</span><Button onClick={()=>openCenter('approvals',r.target)}>{t(r.action)}</Button></div>}
    </div></section>;
 })}
 {requests.length>2&&<Button secondary onClick={()=>openCenter('approvals')}>{t('查看全部待处理')}</Button>}
 {!people.length&&<Button onClick={()=>setPage('personas')}>{t(data.personas.length?'伙伴列表':'添加伙伴')}</Button>}
 <div className="home-companions">{people.map(p=>{
   const s=companionStatus(data,p.id,decisions),starter=data.characters.find((r:any)=>r.id===p.id)?.package?.id;
   const art=starter==='echo-starter-aria'?'aria':starter==='echo-starter-coda'?'coda':'';
   return <section key={p.id} className={'desk-person today-person '+art} aria-label={p.name}>
    <button className="desk-identity" aria-label={t('和 {name} 聊天',{name:p.name})} onClick={()=>openRole(p)}>
    <HomePortrait art={art} person={p}/>
    <span className="desk-name"><strong>{p.name}</strong><span>{t(s.label)}</span><span className="desk-chat">{t('聊一聊')}<Icon name="arrow" size={15}/></span></span>
    </button>
   </section>})}</div>
 <div className="row between today-next"><h2>{t('接下来')}</h2>
    <Button secondary onClick={()=>beginTask()}><Icon name="plus" size={16}/>{t('新建任务')}</Button></div>
 {lines.map(({row,at})=>{
    const p=people.find(v=>v.id===row?.personaId);
    return <button key={row?JSON.stringify([row.personaId,row.key]):'agenda'} className="today-line" onClick={()=>{
       if(row?.personaId)openCompanionTask(row.personaId,row.key,false,at?'rules':'active');
       else if(row)setPage('automation',undefined,undefined,{type:row.type,id:row.id,mode:'status'},{workspace:true});
       else if(event){sessionStorage.setItem('echo.agenda.focus',event.id);setPage('agenda')}
    }}>
    {p?<CharacterPortrait persona={p} className="board-avatar"/>:<Icon name={row?'scheduler':'agenda'}/>}
    <span><strong>{row?boardTitle(row,t):(event&&event.title)}</strong><small>{p?.name??t(row?'应用':'日程')}{!!at&&<> · <AppTime at={at}/></>}</small></span>
    {row&&<small>{t(at?'已安排':row.label)}</small>}<Icon name="chevron" size={15}/>
    </button>
 })}
 {ready&&!lines.length&&<p className="muted">{t('暂无待办安排')}</p>}
 <button className="text-button today-all" onClick={()=>setPage('task-hub',undefined,undefined,undefined,{workspace:true})}>{t('全部任务')}<Icon name="arrow" size={15}/></button>
 </div>
}
