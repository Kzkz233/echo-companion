import './agenda-month.css';
import { useMessageNow } from './message-time.tsx';
import { statusText } from './i18n.ts';
import { locale } from './i18n.ts';
import { t } from './i18n.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { rpc } from './client.ts';
import { localDay, localTime } from '../../../packages/kernel/time.ts';
import { agendaDayRange } from '../../../plugins/agenda/range.ts';
import {PageHeading} from './page-header.tsx';
import {useApp} from './workbench-context.ts';
import { Button,Icon,useConfirm,requestNavigation,useUnsavedChanges } from './ui.tsx';
import { OutputTargetsField } from './output-targets.tsx';
import { AgendaFields, mergeAgendaChanges, useAgendaSelection, useAgendaRefresh, useAgendaMove } from './agenda-interactions.tsx';
const dateInput = (s: string | undefined, timezone: string) =>
  s
    ? localDay(new Date(s), timezone) +
      'T' +
      new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        hourCycle: 'h23',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(s))
    : '';
export function AgendaCalendar({ data, act }: any) {
  const confirmAction = useConfirm();
  const timezone = data.clock?.timezone ?? data.pluginSettings.agenda?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = localDay(useMessageNow(), timezone);
  const currentMonth = () => new Date(Number(today.slice(0,4)), Number(today.slice(5,7)) - 1, 1);
  const [requested]=useState(()=>sessionStorage.getItem('echo.agenda.focus'));
  const [month, setMonth] = useState(currentMonth);
  const [rows, setRows] = useState<any[]>([]),
    [fields, setFields] = useState<any[]>([]),
    [reminders, setReminders] = useState<any[]>([]),
    [form, setForm] = useState<any>({}),
    [editing, setEditing] = useState(false),
    [busy, setBusy] = useState(false);
  const [dirty,markDirty]=useState(false);
  useUnsavedChanges(editing&&dirty,'日程');
  const [reminderDefaults, setReminderDefaults] = useState<{active?:boolean;conversationId:string; personaId:string; outputTargets:string[]}>();
  const [reminderIssue, setReminderIssue] = useState('');
  const reminderOwner = form.personaId || 'companion';
  useEffect(() => {
    let active = true;
    setReminderDefaults(undefined);
    setReminderIssue('');
    if (editing && form.reminder?.enabled) {
      void rpc('agenda.reminderDefaults', { personaId:reminderOwner, conversationId:form.conversationId || undefined })
        .then(result => { if (active) setReminderDefaults(result); })
        .catch(error => { if (active) setReminderIssue(error.message); });
    }
    return () => { active = false; };
  }, [editing, form.reminder?.enabled, reminderOwner, form.conversationId]);
  const revision = useRef(0);
  const reloadRows = useAgendaRefresh(async () => {
    const request = ++revision.current;
    try {
      const items = await rpc('agenda.list');
      if (request === revision.current) { setRows(items); setIssue(''); }
    } catch (error) { if (request === revision.current) setIssue((error as Error).message); }
  });
  const [issue, setIssue] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const selection = useAgendaSelection([rows, month, expanded]);
  const applyChanges = (changes: any[]) => {
    revision.current++;
    setRows(current => mergeAgendaChanges(current, changes));
  };
  const movement = useAgendaMove(act, reloadRows, applyChanges);
  useEffect(() => {
    const queued = new Set(reminders.filter(row => row.state === 'queued').map(row => row.outputId));
    if (!queued.size) return;
    let active = true;
    const listener = (event:any) => {
      if (event.detail.type === 'output.changed' && queued.has(event.detail.data?.outputId))
        void rpc('agenda.reminders').then(rows => { if (active) setReminders(rows); }).catch(() => {});
    };
    window.addEventListener('echo-event', listener);
    return () => { active = false; window.removeEventListener('echo-event', listener); };
  }, [reminders]);
  useEffect(() => {
    let active = true;
    const aux = (type: string) => {
      const read = (operation: string, setter: (v: any[]) => void) =>
        void rpc(operation).then(result => { if (active) setter(result); }).catch(error => { if (active) setIssue(error.message); });
      if (type !== 'agenda.reminder') read('agenda.fields', setFields);
      read('agenda.reminders', setReminders);
    };
    reloadRows();
    aux('open');
    const cb = (e: any) => {
      const type = e.detail.type;
      if (type === 'agenda.updated') { reloadRows(); return; }
      if (type === 'agenda.reminder') { aux(type); return; }
      if (type === 'connection.ready' || type === 'plugins.changed') { reloadRows(); aux(type); }
    };
    window.addEventListener('echo-event', cb);
    return () => { active = false; revision.current++; window.removeEventListener('echo-event', cb); };
  }, [reloadRows]);
  const run = async (fn: () => Promise<any>) => {
    setBusy(true);
    try {
      await act(async () => {
        await fn();
        reloadRows();
      }, undefined, false);
    } finally {
      setBusy(false);
    }
  };
  useEffect(()=>{
    if(!requested||sessionStorage.getItem('echo.agenda.focus')!==requested)return;
    const row=rows.find(r=>r.id===requested);
    if(!row?.start)return;
    sessionStorage.removeItem('echo.agenda.focus');
    const date=localDay(new Date(row.start),timezone);setMonth(new Date(Number(date.slice(0,4)),Number(date.slice(5,7))-1,1));edit(row);
  },[requested,rows]);
  const set = (key: string, value: any) => setForm((f: any) => ({ ...f, [key]: value }));
  const begin = (day?: string) => {
    const roles = data.characters ?? [];
    const active = roles.filter((role:any) => data.characterActivities?.[role.id]?.enabled !== false);
    const defaultConversation = data.pluginSettings.agenda?.conversationId;
    const role = defaultConversation ? roles.find((role:any) => role.mainConversationId === defaultConversation) :
      active.length === 1 ? active[0] : undefined;
    setForm({
      personaId: role?.id,
      date: day,
      allDay: !!day,
      priority: 'normal',
      state: 'open',
      reminder: { enabled: false, minutesBefore: 0 },
    });
    markDirty(false);setEditing(true);
  };
  const edit = (item: any) => {
    setForm({
      ...item,
      allDay: !!item.date,
      start: dateInput(item.start, timezone),
      end: dateInput(item.end, timezone),
    });
    markDirty(false);setEditing(true);
  };
  const days = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const start = 1 - ((first.getDay() + 6) % 7);
    return Array.from({length: 42}, (_, i) => {
      const date = new Date(month.getFullYear(), month.getMonth(), start+i);
      const key = [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
      return { date, key };
    });
  }, [month]);
  const reminderAt=useMemo(()=>{
    if(!form.reminder?.enabled)return;
    const day=form.allDay?form.date:form.start?.slice(0,10);
    if(!day)return;
    const hh=form.allDay?data.pluginSettings?.agenda?.allDayReminderHour??9:Number(form.start.slice(11,13));
    const mm=form.allDay?0:Number(form.start.slice(14,16));
    try{
      const time=localTime(day,hh,mm,timezone)-(form.reminder.minutesBefore??0)*60000;
      return new Intl.DateTimeFormat(locale(),{dateStyle:'medium',timeStyle:'short',timeZone:timezone}).format(time);
    }catch{return}
  },[form,timezone,data.pluginSettings?.agenda?.allDayReminderHour]);
  const buckets = useMemo(() => {
    const result = new Map(days.map(({key}) => [key, [] as any[]]));
    for (const item of rows) {
      const range = agendaDayRange(item, timezone);
      if (range) for (const {key} of days) if (key >= range[0] && key <= range[1]) result.get(key)!.push(item);
    }
    return result;
  }, [rows, days, timezone]);
  const [selected,select]=useState(today);
  const [expandedMonth,showMonth]=useState(()=>localStorage.getItem('echo.calendar.layout')==='detail');
  const drawerError=useApp()?.error;
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    if(!editing)return;
    const node=dialog.current!;
    node.showModal();

    return ()=>node.close();
  },[editing]);
  const pick=(day:string)=>{
    const [year,m]=day.split('-').map(Number);
    if(year!==month.getFullYear()||m!==month.getMonth()+1)setMonth(new Date(year,m-1,1));
    select(day);
  };
  const shift=(amount:number)=>{
    const next=new Date(month.getFullYear(),month.getMonth()+amount,1);
    setMonth(next);
    const first=localDay(new Date(next.getFullYear(),next.getMonth(),1,12),Intl.DateTimeFormat().resolvedOptions().timeZone);
    select(first.slice(0,7)===today.slice(0,7)?today:first);
  };
  const dayItems=buckets.get(selected)??[];
  const unscheduled=rows.filter(i=>!i.date&&!i.start);
  const gridDays=days.slice(0,days.length-(days[35].date.getMonth()!==month.getMonth()?7:0));
  const itemView=(i:any,compact=false)=><div key={i.id} {...selection.props(i)} draggable={!busy&&!movement.moving}
        className={'calendar-entry priority-'+i.priority+' '+i.state+(compact?'':' day-plan')}>
      {i.state!=='cancelled'&&<input type="checkbox" checked={i.state==='done'} disabled={busy}
        aria-label={t(i.state==='done'?'恢复任务 ':'完成任务 ')+i.title}
        onChange={()=>void run(async()=>{
          const saved=await rpc('agenda.save',{...i,state:i.state==='done'?'open':'done'});
          applyChanges([saved]);
        })}/>}
      {!compact&&<time>{i.start?new Intl.DateTimeFormat(locale(),{timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(i.start)):t('All day')}</time>}
      <button type="button" onClick={()=>edit(i)} title={i.notes} aria-label={i.title}>
        <span>{i.title}</span>
        {!compact&&i.reminder?.enabled&&<small>{[i.reminder.minutesBefore?t('提前 {minutes} 分钟',{minutes:i.reminder.minutesBefore}):t('准时提醒'),data.personas.find((p:any)=>p.id===i.personaId)?.name].filter(Boolean).join(' · ')}</small>}
      </button>
      {!compact&&<Icon name="chevron" size={15}/>}
  </div>;
  return (<section className="agenda-month">
    <PageHeading><div className="page-title page-title-actions">
      <h1>{t('日程')}</h1>
      <Button onClick={()=>begin(selected)}><Icon name="plus" size={16}/>{t('New entry')}</Button>
    </div></PageHeading>
    <div className="month-toolbar">
      <button className="icon-button prev-month" aria-label={t('Previous month')} onClick={()=>shift(-1)}><Icon name="chevron" size={15}/></button>
      <strong>{month.toLocaleDateString(locale(),{year:'numeric',month:'long'})}</strong>
      <button className="icon-button" aria-label={t('Next month')} onClick={()=>shift(1)}><Icon name="chevron" size={15}/></button>
      <span className="spacer"/>{movement.undo}{selection.controls}
      <button className="quiet-control" aria-pressed={expandedMonth} onClick={()=>{
        localStorage.setItem('echo.calendar.layout',expandedMonth?'month':'detail');showMonth(!expandedMonth);
      }}>{t(expandedMonth?'紧凑月历':'展开日程')}</button>
      <button className="secondary" onClick={()=>pick(today)}>{t('Today')}</button>
    </div>
    {issue&&<p role="alert" className="error">{issue}</p>}
    <div {...selection.surface}>
      <div className={'calendar-grid month-board'+(expandedMonth?' month-detail':'')}>
        {['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d=><b className="calendar-weekday" key={d}>{t(d)}</b>)}
        {gridDays.map(({date:day,key})=>{
          const items=buckets.get(key)!;
          const open=items.filter(i=>i.state==='open');
          const closed=items.length-open.length;
          const showAll=expanded.has(key);
          return <section key={key} data-agenda-date={key}
             className={'calendar-day'+(day.getMonth()!==month.getMonth()?' outside':'')+(key===today?' today':'')+(key===selected?' picked':'')}
             onDragOver={movement.hover} onDragLeave={movement.leave} onDrop={e=>void movement.drop(e,key)}>
             <button className="month-pick" aria-label={key} aria-pressed={key===selected} onClick={()=>pick(key)}>
               <time dateTime={key} aria-current={key===today?'date':undefined}>{day.getDate()}</time>
               {!expandedMonth&&!!items.length&&<small>{open.length?t('{count} 项待办',{count:open.length}):t('已结束')}</small>}
             </button>
             {expandedMonth&&<>
               <button className="month-add" aria-label={t('Add entry on ')+key} onClick={()=>begin(key)}><Icon name="plus" size={13}/></button>
               {(showAll?items:open).map(i=>itemView(i,true))}
               {closed>0&&<button className="calendar-closed-count" aria-expanded={showAll} onClick={()=>setExpanded(old=>{
                 const next=new Set(old);if(next.has(key))next.delete(key);else next.add(key);return next;
               })}>{t('已结束 {count} 项',{count:closed})}</button>}
             </>}
          </section>
        })}
      </div>
      {!expandedMonth&&<section className="day-plans" data-agenda-date={selected}>
        <h2>{new Intl.DateTimeFormat(locale(),{month:'long',day:'numeric',weekday:'long'}).format(new Date(selected+'T12:00:00'))}</h2>
        {!dayItems.length&&<p className="muted">{t('这一天还没有安排')}</p>}
        {dayItems.map(i=>itemView(i))}
      </section>}
    </div>
    {unscheduled.length>0&&<details className="calendar-extra"><summary>{t('Unscheduled')} · {unscheduled.length}</summary>
          {rows
            .filter((i) => !i.date && !i.start)
            .map((i) => (
              <button className="document-row" key={i.id} onClick={() => edit(i)}>
                {i.title}
              </button>
            ))}
    </details>}
    {reminders.length>0&&<details className="calendar-extra"><summary>{t('Recent reminders')}</summary>
          {reminders
            .slice(0, 10)
            .map((r) => (
              <div key={r.id}>
                <b>{r.title}</b>
                <small> · {statusText(r.state)}</small>
                {r.deliveries?.map((delivery:any) => <small key={delivery.targetId} className="muted"> · {t(delivery.label)} · {statusText(delivery.state)}</small>)}
              </div>
            ))}
    </details>}
    {editing&&<dialog className="task-drawer event-sheet" ref={dialog} aria-label={t(form.id?'Edit entry':'New entry')} onCancel={event=>{event.preventDefault();if(!busy)requestNavigation(()=>setEditing(false))}}>
      <div className="quick-head"><strong>{t(form.id?'Edit entry':'New entry')}</strong>
        <button className="icon-button" aria-label={t('关闭')} disabled={busy} onClick={()=>requestNavigation(()=>setEditing(false))}><Icon name="close"/></button>
      </div>
      <div className="quick-body" onChange={()=>markDirty(true)}>
              <label className="field">
                <span>{t('Title')}</span>
                <input
                  aria-label={t('Calendar title')}
                  value={form.title ?? ''}
                  onChange={(e) => set('title', e.target.value)}
                />
              </label>

              <label className="toggle-field">
                <span>{t('All day')}</span>
                <input
                  type="checkbox"
                  checked={form.allDay ?? false}
                  onChange={(e) => {
                    set('allDay', e.target.checked);
                    if (!e.target.checked&&!form.start&&form.date)set('start',form.date+'T09:00');
                    if (e.target.checked && !form.date)
                      set('date', (form.start ?? today).slice(0, 10));
                  }}
                />
              </label>
              {form.allDay ? (
                <>
                  <label className="field">
                    <span>{t('Date')}</span>
                    <input
                      type="date"
                      value={form.date ?? ''}
                      onChange={(e) => set('date', e.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>{t('结束日期（可选）')}</span>
                    <input
                      type="date"
                      min={form.date}
                      value={form.dateEnd ?? ''}
                      onChange={(event) => set('dateEnd', event.target.value)}
                    />
                  </label>
                </>
              ) : (
                <>
                  {['start', 'end'].map((key) => (
                    <label className="field" key={key}>
                      <span>{key === 'start' ? t('Start') : t('End')}</span>
                      <input
                        type="datetime-local"
                        value={form[key] ?? ''}
                        onChange={(e) => set(key, e.target.value)}
                      />
                    </label>
                  ))}
                </>
              )}
              <label className="toggle-field">
                <span>{t('Remind me')}</span>
                <input
                  type="checkbox"
                  checked={form.reminder?.enabled ?? false}
                  onChange={(e) => set('reminder', { ...form.reminder, enabled: e.target.checked })}
                />
              </label>
              {form.reminder?.enabled && (
                <>
                <label className="field">
                  <span>{t('提醒伙伴')}</span>
                  <select aria-label={t('提醒伙伴')} value={form.personaId || 'companion'} onChange={e =>
                    setForm({ ...form, personaId:e.target.value, conversationId:undefined,
                      reminder:{ ...form.reminder, outputTargets:undefined } })}>
                    {(!data.characters.some((role:any) => role.id === 'companion')) &&
                      <option value="companion">{t('沿用日程默认绑定')}</option>}
                    {data.characters
                      .map((role:any) => <option key={role.id} value={role.id}>
                        {data.personas.find((p:any) => p.id === role.id)?.name ?? role.id}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span>
                    {t('提前提醒（分钟）')}
                  </span>
                  <input
                    type="number"
                    min="0"
                    max="43200"
                    value={form.reminder?.minutesBefore ?? 0}
                    onChange={(e) =>
                      set('reminder', { ...form.reminder, minutesBefore: Number(e.target.value) })
                    }
                  />
                </label>
                {reminderIssue && <p role="alert">{reminderIssue}</p>}
                {reminderDefaults && !reminderDefaults.active && <p className="warning">{t('提醒已暂停，请启用伙伴及其日程提醒。')}</p>}
                {reminderDefaults && !reminderDefaults.conversationId && <small>{t('未指定伙伴，仅在通知中心记录。')}</small>}
                {reminderDefaults?.conversationId && <>
                  <label className="inline-toggle"><input type="checkbox" checked={form.reminder.outputTargets === undefined}
                    onChange={e => set('reminder', { ...form.reminder,
                      outputTargets:e.target.checked ? undefined : reminderDefaults.outputTargets })} />
                    {t('使用伙伴的提醒渠道')}
                  </label>
                  {form.reminder.outputTargets===undefined && <OutputTargetsField summaryOnly value={reminderDefaults.outputTargets} personaId={reminderDefaults.personaId} conversationId={reminderDefaults.conversationId} source="agenda"/>}
                  {form.reminder.outputTargets !== undefined && <OutputTargetsField
                    value={form.reminder.outputTargets} personaId={reminderDefaults.personaId}
                    conversationId={reminderDefaults.conversationId} source="agenda"
                    onChange={(outputTargets:string[]) => set('reminder', { ...form.reminder, outputTargets })} />}
                </>}
                </>
              )}
              <label className="field">
                <span>{t('Notes')}</span>
                <textarea value={form.notes ?? ''} onChange={(e) => set('notes', e.target.value)} />
              </label>
              <details className="setup-capability"><summary>{t('更多设置')}</summary>
              {(['priority', 'state'] as const).map((key) => (
                <label className="field" key={key}>
                  <span>{key === 'priority' ? t('Priority') : t('State')}</span>
                  <select
                    aria-label={key === 'priority' ? t('Priority') : t('State')}
                    value={form[key] ?? (key === 'priority' ? 'normal' : 'open')}
                    onChange={(e) => set(key, e.target.value)}
                  >
                    {(key === 'priority'
                      ? ['low', 'normal', 'high']
                      : ['open', 'done', 'cancelled']
                    ).map((v) => (
                      <option key={v} value={v}>
                        {key === 'state'
                          ? statusText(v)
                          : t(({ low: '低', normal: '普通', high: '高' } as any)[v] ?? v)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <AgendaFields
                fields={fields}
                value={form.extensions}
                onChange={(value: any) => set('extensions', value)}
              />
              <label className="field">
                <span>{t('Conversation (optional)')}</span>
                <select
                  value={form.conversationId ?? ''}
                  onChange={(e) => setForm({ ...form, conversationId:e.target.value || undefined,
                    reminder:{ ...form.reminder, outputTargets:undefined } })}
                >
                  <option value="">{t('No per-entry binding')}</option>
                  {data.conversations.filter((c:any) => reminderOwner === 'companion' || c.personaId === reminderOwner || c.id === form.conversationId).map((c: any) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </label>
              </details>
              {reminderAt&&<p className="next-reminder">{t('提醒时间')} · {reminderAt} · {timezone}</p>}
      </div>
      {drawerError&&<p className="drawer-error" role="alert">{drawerError}</p>}
      <footer className="wizard-actions">
                <button
                  className="primary"
                  disabled={busy || !form.title?.trim()}
                  onClick={() =>
                    void run(async () => {
                      const saved=await rpc('agenda.save', {
                        ...form,
                        date: form.allDay ? form.date || undefined : undefined,
                        dateEnd: form.allDay ? form.dateEnd || undefined : undefined,
                        start:
                          !form.allDay && form.start
                            ? new Date(
                                localTime(
                                  form.start.slice(0, 10),
                                  Number(form.start.slice(11, 13)),
                                  Number(form.start.slice(14, 16)),
                                  timezone,
                                ),
                              ).toISOString()
                            : undefined,
                        end:
                          !form.allDay && form.end
                            ? new Date(
                                localTime(
                                  form.end.slice(0, 10),
                                  Number(form.end.slice(11, 13)),
                                  Number(form.end.slice(14, 16)),
                                  timezone,
                                ),
                              ).toISOString()
                            : undefined,
                        conversationId: form.conversationId || undefined,
                      });
                      const day=saved.date||(saved.start?localDay(new Date(saved.start),timezone):undefined);
                      if(day)pick(day);
                      setEditing(false);
                    })
                  }
                >
                  {' '}
                  {t('Save entry')}{' '}
                </button>
                {form.id && (
                  <button className="text-button remove-event"
                    disabled={busy}
                    onClick={async () => {
                      if (
                        await confirmAction({
                          title: t('删除这条日程？'),
                          description: '“' + form.title + '”及其后续提醒会被移除。',
                          danger: true,
                          confirmLabel: t('删除日程'),
                        })
                      )
                        void run(async () => {
                          await rpc('agenda.remove', { id: form.id, revision: form.revision });
                          setEditing(false);
                        });
                    }}
                  >
                    {' '}
                    {t('Delete')}{' '}
                  </button>
                )}
      </footer>
    </dialog>}
  </section>
  );
}
