import {createPortal} from 'react-dom';
import {useApp} from './workbench-context.ts';
import {type ReactNode, type KeyboardEvent} from 'react';
import { Icon } from './ui.tsx';
import { useAppTimezone, useMessageNow } from './message-time.tsx';
import { t,locale } from './i18n.ts';
import { BrandMark, BrandWordmark } from './brand.tsx';
import { WindowControls, nativeWindowChrome } from './window-chrome.tsx';

export type PageTab = { id: string; text: string; badge?: ReactNode };

/** Status changes use a reserved slot in every navigation scope. */
export function HeaderStatus({
  interactions,
  unread,
  openPending,
}: {
  interactions: number;
  unread: number;
  openPending: () => void;
}) {
  return (
    <span className="header-status-slot">
      <button className="icon-button" aria-haspopup="dialog" onClick={openPending}
        title={t('通知中心')+(interactions?' · '+t('待确认')+' '+interactions:'')}
        aria-label={t('通知中心')}>
        <Icon name="notifications" size={18}/>
        {interactions>0?<b className="decision-count">{interactions>99?'99+':interactions}</b>:unread>0&&<span className="unread-dot"/>}
      </button>
    </span>
  );
}
export function RoleHeaderActions({configure}:{configure:()=>void}){
  return <button type="button" className="partner-configure" title={t('伙伴偏好')} aria-label={t('配置伙伴')} onClick={configure}>
    <Icon name="settings" size={16}/><span>{t('偏好')}</span>
  </button>;
}

/** Parent navigation owns its geometry; selecting a child only changes its state. */
export function PageTabs({
  items,
  selected,
  label,
  onSelect,
  prefix = 'sheet',
  controls,
}: {
  items: PageTab[];
  selected: string;
  label: string;
  onSelect: (id: string) => void;
  prefix?: string;
  controls?: string;
}) {
  const keyDown = (event: KeyboardEvent) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const current = Math.max(
      0,
      items.findIndex((item) => item.id === selected),
    );
    const next =
      items[
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? items.length - 1
            : (current + (event.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length
      ];
    if (!next) return;
    onSelect(next.id);
    requestAnimationFrame(() => document.getElementById(prefix + '-' + next.id)?.focus());
  };
  return (
    <div className="page-sheets" role="tablist" aria-label={t(label)} onKeyDown={keyDown}>
      {items.map((item) => (
        <button
          key={item.id}
          id={prefix + '-' + item.id}
          data-view={item.id}
          role="tab"
          tabIndex={selected === item.id ? 0 : -1}
          aria-selected={selected === item.id}
          aria-controls={controls ?? 'view-' + item.id}
          onClick={() => onSelect(item.id)}
        >
          <span className="tab-label" data-label={t(item.text)}>
            <span>{t(item.text)}</span>
          </span>
          {item.badge}
        </button>
      ))}
    </div>
  );
}

/** Registered page actions keep their owning component's state and events. */
export function PageHeading({children}:{children:ReactNode}){
  const host=useApp()?.heading;
  return host ? createPortal(children,host) : <>{children}</>;
}
function TodayDate(){
  const now=useMessageNow(),timeZone=useAppTimezone();
  const format=(options:Intl.DateTimeFormatOptions)=>new Intl.DateTimeFormat(locale(),{...options,timeZone}).format(now);
  return <time>{format({month:'long',day:'numeric'})} · {format({weekday:'long'})}</time>;
}
export function PageHeader({
  scope,
  title,
  role = false,
  tabs,
  actions,
  brand = false,
  status, portrait, today,bindHeading,inlineTabs,
}: {
  scope: string;
  title: string;
  role?: boolean;
  tabs?: ReactNode;
  actions: ReactNode;
  brand?: boolean;
  portrait?: ReactNode;
  today?:boolean;
  inlineTabs?:boolean;
  bindHeading?:(node:HTMLDivElement|null)=>void;
  status?: ReactNode;
}) {
  return (
    <><header
      className={'topbar' + (role ? ' role-topbar' : today?' today-bar':bindHeading?' integrated-bar':'')}
      data-tauri-drag-region={nativeWindowChrome ? 'deep' : undefined}
    >
      {brand && nativeWindowChrome && (
        <div className="window-brand">
          <BrandMark />
          <BrandWordmark />
        </div>
      )}
      {inlineTabs&&tabs}
      {bindHeading?<div className="page-heading-slot" ref={bindHeading}>
        <h1 className="heading-fallback">{t(title)}</h1>
      </div>:<div className="header-identity" aria-label={t(scope)}>
        {today?<><h1>{t('今天')}</h1><TodayDate/></>:<>
        {portrait}
        <strong title={title}>{role?title:t(title)}</strong>
        {status}</>}
      </div>}
      {!bindHeading&&tabs}
      <div className="topbar-actions">{actions}</div>
      <WindowControls />
    </header>{bindHeading&&!inlineTabs&&tabs}</>
  );
}
