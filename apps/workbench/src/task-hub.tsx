import {hasNextRun} from '../../../packages/contracts/automation-progress.ts';
import { CharacterWizard } from './character-wizard.tsx';
import { useState, useEffect, useRef } from 'react';
import { useApp } from './workbench-context.ts';
import { useWorkBoard } from './use-work-board.ts';
import { boardTitle,inSection, type BoardRow, type TaskSection } from './companion-activity.ts';
import { PageTabs,PageHeading } from './page-header.tsx';
import { CharacterPortrait } from './character-portrait.tsx';
import { AppTime } from './message-time.tsx';
import { t } from './i18n.ts';
import { Button, Icon, requestNavigation } from './ui.tsx';
import { RecordedTasks } from './task-history.tsx';
import { TaskDetail } from './task-workspace.tsx';
import { DelegationView } from './character-workspace.tsx';

type Partner = { id: string; name: string };
const sections = [
  { id: 'all', text: '全部' },
  { id: 'active', text: '进行中' },
  { id: 'rules', text: '任务安排' },
  { id: 'paused', text: '已暂停' },
  { id: 'review', text: '待恢复' },
  { id: 'history', text: '历史任务' },
];
const rowKey = (r: BoardRow) => JSON.stringify([r.personaId, r.key]);
function initial(key: string) {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? {};
  } catch {
    return {};
  }
}
export function TaskHub({ personaId }: { personaId?: string }) {
  const { data, act, setPage, openSettings, openTask, openCenter, decisions } = useApp();
  const [editor,edit]=useState<{owner:Partner;scheduled?:boolean;id?:string;type?:string}>();
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{if(editor)dialog.current?.showModal()},[editor]);
  const key = personaId ? 'echo.task-view.' + personaId : 'echo.global-board';
  const [saved] = useState(() => initial(key));
  const [tab, change] = useState<TaskSection>(
    sections.some((s) => s.id === saved.tab) ? saved.tab : saved.history ? 'history' : 'all',
  );
  const [filter, choose] = useState(personaId ? 'partner:' + personaId : 'all');
  const [selected, open] = useState<string | undefined>(saved.create?undefined:saved.selected);
  const [create, creating] = useState(Boolean(saved.create));
  const [goal, describe] = useState<string>(saved.goal??'');
  const [manual, assign] = useState<Partner>();
  const { rows, ready, issue } = useWorkBoard();
  const owners = data.personas as Partner[];
  const person = owners.find((p) => filter === 'partner:' + p.id);
  const tasks = rows.filter(
    (row) =>
      filter === 'all' ||
      (filter === 'app' ? !row.personaId : person && person.id === row.personaId),
  );
  const current =
    selected &&
    tasks.find(
      (r) =>
        selected === rowKey(r) ||
        (!!personaId && (selected === r.key || r.threads.some((w) => w.id === selected))),
    );
  useEffect(() => {
    sessionStorage.setItem(key, JSON.stringify({ tab }));
  }, [key, tab, selected]);
  const visible = tasks.filter((r) => inSection(r, tab));
  if (tab === 'history')
    visible.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  const back = () => {
    if (current && !inSection(current, tab)) change(current.inactive ? 'history' : 'rules');
    open(undefined);
    assign(undefined);
  };
  const [target, to] = useState<string>(saved.target??'');
  const who =
    owners.find((p) => p.id === target) ??
    person ??
    owners.find((p) => data.characterActivities[p.id]?.enabled !== false) ??
    owners[0];
  const panel=editor&&<dialog className="task-drawer" aria-label={t(editor.id?'编辑任务':'新建任务')} ref={dialog}
    onCancel={e=>{e.preventDefault();requestNavigation(()=>edit(undefined))}}>
    <CharacterWizard key={editor.owner.id} {...{data,act,openSettings,openTask}}
     changeOwner={!editor.id&&!personaId&&owners.length>1?(owner:Partner,requirement:string)=>{
        to(owner.id);describe(requirement);edit({...editor,owner});
     }:undefined} initialStep={4} initialField="task-editor"
     personaId={editor.owner.id} initialTaskId={editor.id} initialType={editor.type}
     initialGoal={editor.scheduled?goal.trim():''} scheduleGoal={editor.scheduled} onClose={()=>edit(undefined)}
     onComplete={(_:unknown,task?:{type:string;id:string})=>{
       describe('');creating(false);edit(undefined);change('rules');
       open(task?JSON.stringify([editor.owner.id,task.type+':'+task.id]):undefined);
     }}/>
  </dialog>;
  if (manual)
    return (
      <div className="task-workspace task-hub">
        <Button secondary onClick={() => requestNavigation(back)}>
          {t('返回任务列表')}
        </Button>
        <DelegationView
          data={data}
          act={act}
          setPage={setPage}
          personaId={manual.id}
          initialGoal={goal}
          onCreated={(id: string) => {
            describe('');
            open(JSON.stringify([manual.id, id]));
            change('active');
            assign(undefined);
          }}
        />
      </div>
    );
  if (current && ready)
    return (
      <div className="task-workspace task-hub">
        <TaskDetail key={rowKey(current)} row={current} back={back} edit={()=>{
          const owner=owners.find(p=>p.id===current.personaId);
          if(owner)edit({owner,id:current.id,type:current.type});
        }}/>{panel}
      </div>
    );
  return (
    <div className="task-workspace task-hub">
      {panel}
      <PageHeading><header className="desk-title">
        <h1>{t('任务')}</h1>
        <div className="row wrap">
          {personaId&&<button className="secondary" onClick={()=>setPage('character-session',undefined,undefined,undefined,{roleId:personaId})}><Icon name="diagnostics" size={16}/>{t('后台工作会话')}</button>}
          {!personaId && (
            <select
              aria-label={t('任务归属')}
              value={filter}
              onChange={(e) => {
                choose(e.target.value);
                open(undefined);
                to('');
              }}
            >
              <option value="all">{t('全部')}</option>
              {owners.map((p) => (
                <option key={p.id} value={'partner:' + p.id}>
                  {p.name}
                </option>
              ))}
              <option value="app">{t('应用')}</option>
            </select>
          )}
          <Button onClick={() => creating(!create)} aria-expanded={create}>
            <Icon name={create ? 'close' : 'plus'} size={16} />
            {t(create ? '取消' : '新建任务')}
          </Button>
        </div>
      </header></PageHeading>
      {create && (
        <div className="board-new">
          {filter !== 'app' && who && (
            <>
              {data.plugins.some((p:any)=>p.enabled&&p.id==='delegation') && (
                <label className="field task-goal">
                  <span>{t('工作目标')}</span>
                  <textarea aria-label={t('工作目标')} value={goal} rows={2} maxLength={50000} onChange={e=>describe(e.target.value)}
                    placeholder={t('想让伙伴做什么？也可以直接选择现成任务。')}/>
                </label>
              )}
              {!person && (
                <select
                  aria-label={t('选择伙伴')}
                  value={who.id}
                  onChange={(e) => to(e.target.value)}
                >
                  {owners.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              {data.plugins.some((p: any) => p.enabled && p.id === 'delegation') && (
                <Button
                  secondary
                  onClick={() => {
                    assign(who);
                    creating(false);
                  }}
                >
                  {t('现在交给伙伴')}
                </Button>
              )}
              <Button
                secondary
                onClick={() => {
                  edit({owner:who,scheduled:true});
                }}
              >
                {t('安排时间')}
              </Button>
              <Button secondary onClick={()=>edit({owner:who})}>{t('选择任务类型')}</Button>
            </>
          )}
          {!personaId && !goal.trim() && (
            <button className="text-button" onClick={()=>setPage('automation', undefined, undefined, undefined, { workspace: true })}>
              {t('应用维护任务')}
            </button>
          )}
        </div>
      )}
      <PageTabs
        items={sections}
        label="任务列表"
        prefix="board"
        controls="board-list"
        selected={tab}
        onSelect={(v) => {
          open(undefined);
          change(v as TaskSection);
        }}
      />
      <section id="board-list" role="tabpanel" aria-labelledby={'board-' + tab}>
        {issue && <p role="status">{t('部分动态暂时不可用')}</p>}
        {!ready && <p className="board-empty">{t('正在打开…')}</p>}
        {ready &&
          visible.map((r) => {
            const owner = owners.find((p) => p.id === r.personaId);
            const question =
              r.waiting &&
              decisions.requests.find((d: any) =>
                r.threads.some((w) => w.conversationId === d.target.conversationId),
              );
            const planned = (tab==='rules'||tab==='all') && hasNextRun(r.item) && !r.running && !r.waiting;
            const date = planned ? r.item?.nextAt : r.updatedAt;
            return (
              <button
                className="board-row"
                key={rowKey(r)}
                onClick={() =>
                  question ? openCenter('approvals', question.target) : open(rowKey(r))
                }
              >
                {owner ? (
                  <CharacterPortrait className="board-avatar" persona={owner} />
                ) : (
                  <span className="board-avatar">
                    <Icon name="settings" />
                  </span>
                )}
                <span className="board-copy">
                  <strong>{boardTitle(r,t)}</strong>
                  <small>
                    {owner?.name ?? t('应用')}
                    {!!r.item?.unfinishedCount && <> · {t('待恢复 {count} 批',{count:r.item.unfinishedCount})}</>}
                    {date && (
                      <>
                        {' '}
                        · {planned ? t('下次执行') + ' ' : ''}
                        <AppTime at={date} />
                      </>
                    )}
                  </small>
                </span>
                <span
                  className="board-state"
                  data-mode={question ? 'ask' : r.running ? 'busy' : 'idle'}
                >
                  {t(question ? question.action : planned && !r.attention ? '已安排' : r.label)}
                </span>
                <Icon name="chevron" size={15} />
              </button>
            );
          })}
        {ready && !visible.length && (
          <div className="board-empty">
            <Icon name="check" size={22} />
            <span>
              {t(
                tab === 'active'
                  ? '目前没有进行中的任务'
                  : tab === 'rules'
                    ? '还没有任务安排'
                    : '暂无记录',
              )}
            </span>
          </div>
        )}
        {tab === 'history' && person && (
          <RecordedTasks key={person.id} personaId={person.id} act={act} />
        )}
      </section>
    </div>
  );
}
