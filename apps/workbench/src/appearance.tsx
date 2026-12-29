import { useEffect, useState, type ReactNode } from 'react';
import { Icon, Button } from './ui.tsx';
import { rpc } from './client.ts';
import { colorContrast,defaultAccent } from '../../../packages/contracts/appearance.ts';
import { markPreferencesSaved, preferences, setPreferences, t, usePreferences, type Preferences } from './i18n.ts';
import {useApp} from './workbench-context.ts';
import {CharacterPortrait} from './character-portrait.tsx';
import {LoginStartup} from './login-startup.tsx';

let revision=0;
let queue=Promise.resolve();
let failure='';
const report=(message:string)=>{
  failure=message;
  window.dispatchEvent(new Event('echo:preference-status'));
};
// Serialize updates across preference pages, including immediate navigation away.
export function updatePreferences(patch:Partial<Preferences>){
  const next={...preferences(),...patch};
  const ticket=++revision;
  setPreferences(next,true);
  queue=queue.then(async()=>{
    if(ticket!==revision)return;
    try{
      await rpc('preferences.save',next);
      if(ticket===revision){markPreferencesSaved();report('')}
    }catch(e){if(ticket===revision)report((e as Error).message)}
  });
  return queue;
}
function Sheet({title,action,children}:{title:string;action?:ReactNode;children:ReactNode}){
  const [issue,setIssue]=useState(failure);
  useEffect(()=>{const listener=()=>setIssue(failure); window.addEventListener('echo:preference-status',listener);return ()=>window.removeEventListener('echo:preference-status',listener)},[]);
  return <div className="preference-sheet">
    <div className="page-title"><h1>{t(title)}</h1>{action}</div>
    {issue&&<div className="warning" role="alert">{issue} <Button secondary onClick={()=>void updatePreferences({})}>{t('重试')}</Button></div>}
    {children}
  </div>
}
function Row({title,help,children}:{title:string;help?:string;children:ReactNode}){
  return <div className="pref-line"><span>{t(title)}{help&&<small>{t(help)}</small>}</span>{children}</div>
}
type Key=keyof Preferences;
function Switch({name,title,help,initial=false}:{name:Key;title:string;help?:string;initial?:boolean}){
  const p=usePreferences();
  return <Row title={title} help={help}><input type="checkbox" className="pref-switch" aria-label={t(title)} checked={Boolean(p[name]??initial)}
    onChange={e=>void updatePreferences({[name]:e.target.checked})}/></Row>
}
function Choice({name,title,items,help}:{name:Key;title:string;items:[string,string][];help?:string}){
  const p=usePreferences();
  return <Row title={title} help={help}><select aria-label={t(title)} value={String(p[name]??items[0][0])}
   onChange={e=>void updatePreferences({[name]:e.target.value})}>{items.map(([id,label])=><option key={id} value={id}>{t(label)}</option>)}</select></Row>
}
function Stepper({name,title,min,max,step=1,initial}:{name:'uiFontSize'|'chatFontSize'|'zoom';title:string;min:number;max:number;step?:number;initial:number}){
  const value=usePreferences()[name]??initial;
  const stepButton=(n:number)=><button type="button" disabled={value+n<min||value+n>max}
   aria-label={t(n>0?'增大{setting}':'减小{setting}',{setting:t(title)})}
   onClick={()=>void updatePreferences({[name]:value+n})}>{n>0?'+':'−'}</button>;
  return <Row title={title}><div className="pref-step">{stepButton(-step)}<output aria-label={t(title)}>{value}{name==='zoom'?'%':' px'}</output>{stepButton(step)}</div></Row>
}
export function AppearanceSettings(){
  const prefs=usePreferences(),{data}=useApp();
  const sample=data.personas.find((p:any)=>data.characterActivities?.[p.id]?.enabled!==false)??data.personas[0];
  const reset=()=>updatePreferences({theme:'system',accent:defaultAccent,font:'system',uiFontSize:15,chatFontSize:16,zoom:100,highContrast:false,reducedMotion:false});
  return <Sheet title="外观与语言" action={<button className="text-button" type="button" onClick={()=>void reset()}>{t('恢复外观默认')}</button>}>
    <section className="appearance-settings">
    <div className="theme-grid" role="group" aria-label={t('界面外观')}>
    {([['system','跟随系统'],['light','浅色'],['dark','深色']] as const).map(([mode,title])=>
     <button className="theme-option" type="button" key={mode} aria-pressed={(prefs.theme??'system')===mode}
        onClick={()=>void updatePreferences({theme:mode})}>
        <span className={'theme-example '+mode} aria-hidden="true">
          <span className="mini-ui"><i/></span>{mode!=='light'&&<span className="mini-ui night"><i/></span>}
        </span>
        <span>{(prefs.theme??'system')===mode&&<Icon name="check" size={16}/>}{t(title)}</span>
     </button>)}
    </div>
    <Row title="强调色"><div className="pref-swatches">
      {[['#255db9','海蓝'],['#1f647a','湖蓝'],['#5969c9','靛蓝'],['#168477','青绿'],['#b65f86','蔷薇'],['#a77729','琥珀']].map(([accent,name])=>
        <button key={accent} type="button" title={t(name)} aria-label={t(name)} aria-pressed={accent===prefs.accent} style={{background:accent,color:colorContrast(accent,'#ffffff')>=4.5?'#fff':'#111'}}
         onClick={()=>void updatePreferences({accent})}>{accent===prefs.accent&&<Icon name="check" size={15}/>}</button>)}
      <input type="color" aria-label={t('自定义主题色')} title={t('自定义主题色')} value={prefs.accent} onChange={e=>void updatePreferences({accent:e.target.value})}/>
    </div></Row>
    <h2>{t('文字与显示')}</h2>
    <div className="typography-preview">{sample&&<CharacterPortrait persona={sample} className="sample-face"/>}
      <div><b>{sample?.name??'Echo'}</b> <small>16:45</small><div>{t('还有 15 分钟就出发了，记得带上相机。')}</div></div></div>
    <div className="type-grid">
      <Choice name="font" title="字体" items={[['system','系统默认'],['yahei','微软雅黑'],['deng','等线'],['song','宋体']]}/>
      <Stepper name="zoom" title="整体缩放" min={90} max={130} step={10} initial={100}/>
      <Stepper name="uiFontSize" title="界面字号" min={13} max={19} initial={15}/>
      <Stepper name="chatFontSize" title="聊天字号" min={14} max={24} initial={Math.max(16,prefs.uiFontSize??15)}/>
    </div>
    <Switch name="highContrast" title="增强界面对比" help="加深分隔线与控件边界。"/>
    <Switch name="reducedMotion" title="减少动态效果" help="减少界面运动，保留必要的状态反馈。"/>
    <h2>{t('语言')}</h2><Choice name="language" title="界面语言" items={[['zh-CN','简体中文'],['en','English']]}/>
    </section>
  </Sheet>
}
export function GeneralSettings(){
  const {data,openWorkbench,quickEdit}=useApp();
  return <Sheet title="常规">
    <Choice name="landing" title="打开 Echo 时" items={[['home','今天'],['last','上次离开的页面'],['chat','伙伴聊天']]}/>
    {'__TAURI_INTERNALS__' in window&&<><LoginStartup/><Switch name="closeToTray" title="关闭主窗口后留在系统托盘" initial help="保持后台运行，让提醒和计划任务继续执行。"/></>}
    <h2>{t('快捷键')}</h2><Choice name="shortcut" title="查找功能" items={[['k','Ctrl + K'],['/','Ctrl + /']]}/>
    <Row title="关闭当前面板"><kbd>Esc</kbd></Row>
    <h2>{t('我的伙伴')}</h2>
    {data.personas.map((p:any)=><button className="person-pref" key={p.id} onClick={()=>quickEdit({id:p.id})}>
      <CharacterPortrait persona={p}/><strong>{p.name}</strong><Icon name="chevron" size={16}/></button>)}
    <Button secondary onClick={()=>void openWorkbench('personas')}>{t('管理伙伴')}</Button>
  </Sheet>
}
export function ChatPreferences(){
  const prefs=usePreferences();
  return <Sheet title="聊天与通知">
    <Choice title="发送消息" name="sendKey" items={[['enter','Enter'],['ctrl-enter','Ctrl + Enter']]}/>
    <Switch title="显示消息时间" name="showTime" initial/>
    <h2>{t('本机提醒')}</h2>
    <Choice name="alerts" title="通知范围" help="不改变已安排任务的汇报位置。" items={[['off','仅在应用中显示'],['decisions','需要我决定时'],['all','新消息和待处理事项']]}/>
    {prefs.alerts&&prefs.alerts!=='off'&&<>
      <Switch name="alertSound" title="通知声音"/>
      <Switch name="quiet" title="定时免打扰" help="静音期间仍可在应用中查看。"/>
      {prefs.quiet&&(['quietFrom','quietTo'] as const).map((k,i)=>
        <Row key={k} title={i?'结束时间':'开始时间'}><input aria-label={t(i?'结束时间':'开始时间')} type="time" value={prefs[k]??(i?'08:00':'22:00')} onChange={e=>{if(e.target.value)void updatePreferences({[k]:e.target.value})}}/></Row>)}
    </>}
  </Sheet>
}
