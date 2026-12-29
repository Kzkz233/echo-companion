import { useEffect, useState, useRef } from 'react';
import { rpc } from './client.ts';
import { t, preferences } from './i18n.ts';

export function usePageBadges(connected: boolean, page: string, personaId?: string) {
  const [snapshot, setRows] = useState<any[]>();
  const rows=snapshot??[];
  useEffect(() => {
    if (!connected) return;
    let alive = true,
      timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const next = await rpc('frontend.badges');
      if (!alive) return;
      const visible = document.visibilityState === 'visible' && document.hasFocus();
      const current = next.find((r: any) => r.page === page && r.personaId === personaId);
      if (visible && current?.cursors.length && current.count > current.pending) {
        await rpc('frontend.read', { page, personaId, cursors: current.cursors });
        if (alive) setRows(await rpc('frontend.badges'));
      } else setRows(next);
    };
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void load().catch(() => {}), 350);
    };
    const event = (e: any) => {
      if (
        /message|output|notification|approval|knowledge|semantic|task|interaction/.test(
          e.detail?.type ?? '',
        )
      )
        refresh();
    };
    void load().catch(() => {});
    window.addEventListener('echo-event', event);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      alive = false;
      clearTimeout(timer);
      window.removeEventListener('echo-event', event);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [connected, page, personaId]);
  useDesktopAlert(rows,connected&&!!snapshot);
  return (pages: string[], role?: string) =>
    rows.reduce(
      (sum, r) => sum + (pages.includes(r.page) && r.personaId === role ? r.count : 0),
      0,
    );
}
function useDesktopAlert(rows:any[],connected:boolean){
  const baseline=useRef<{pending:number;messages:number}>(undefined);
  useEffect(()=>{
    if(!('__TAURI_INTERNALS__' in window)||new URLSearchParams(location.search).has('window'))return;
    if(!connected){baseline.current=undefined;return}
    const pending=rows.reduce((n,row)=>n+row.pending,0);
    const messages=rows.reduce((n,row)=>n+(['character','notifications','groups'].includes(row.page)?row.count-row.pending:0),0);
    const old=baseline.current;
    baseline.current={pending,messages};
    const p=preferences();
    if(!old||!p.alerts||p.alerts==='off'||document.hasFocus())return;
    const decision=pending>old.pending;
    if(!decision&&(p.alerts!=='all'||messages<=old.messages))return;
    const now=new Date(),clock=now.toTimeString().slice(0,5),from=p.quietFrom??'22:00',to=p.quietTo??'08:00';
    if(p.quiet&&(from<to?clock>=from&&clock<to:clock>=from||clock<to))return;
    void import('@tauri-apps/api/core').then(({invoke})=>invoke('desktop_alert',{decision,sound:p.alertSound===true,english:p.language==='en'})).catch(()=>{});
  },[rows,connected]);
}
export function UnreadDot({ count }: { count: number }) {
  return count > 0 ? (
    <span
      className="unread-dot"
      role="status"
      aria-label={t('有未读内容')}
      title={t('有未读内容')}
    />
  ) : null;
}
