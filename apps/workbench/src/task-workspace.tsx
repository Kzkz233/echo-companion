import { editedCharacter,taskKey } from '../../../plugins/persona/character-edits.ts';
import type { CharacterDraft } from '../../../plugins/persona/character-contracts.ts';
import { useState } from 'react';
import { useApp } from './workbench-context.ts';
import { t } from './i18n.ts';
import { rpc } from './client.ts';
import {PageHeading} from './page-header.tsx';
import { Button, Icon, requestNavigation,useConfirm } from './ui.tsx';
import { AutomationView } from './automation-view.tsx';
import { TaskHistory } from './task-history.tsx';
import { FailurePanel } from './task-failure.tsx';
import { DelegationView } from './character-workspace.tsx';
import { ChatView } from './chat-view.tsx';
import { boardTitle,type BoardRow } from './companion-activity.ts';

export function TaskDetail({ row, back,edit }: { row: BoardRow; back: () => void;edit:()=>void }) {
  const { data, act, setPage, openTask } = useApp();
  const personaId = row.personaId;
  const person = data.personas.find((p: any) => p.id === personaId);
  const roleTasks = data.characters.find((p: any) => p.id === personaId)?.taskIds ?? [];
  const [thread, setThread] = useState<string>();
  const [changing,setChanging]=useState(false);
  const confirm=useConfirm();
  async function toggle(remove=false){
    if(changing || !row.item || !personaId)return;
    if(remove&&(!row.canRemove||!await confirm({title:t('移除任务'),description:row.name+' · '+t('已有运行记录会保留。'),confirmLabel:t('移除任务'),danger:true})))return;
    const enabled=!row.item.enabled;
    setChanging(true);
    try{
      const ok=await act(async()=>{
        const before=await rpc<CharacterDraft>('persona.character.read',{id:personaId});
        const entry=before.tasks.find(r=>r.id===row.id&&r.type===row.type);
        if(!entry)throw new Error(t('任务不存在，请返回列表刷新。'));
        if(remove){
          const tasks=before.tasks.filter(r=>r!==entry);
          return rpc('persona.character.patch',{id:personaId,changes:editedCharacter(before,{...before,tasks},new Set([taskKey(entry)])),requestId:crypto.randomUUID()});
        }
        if(entry.settings.enabled===enabled)return;
        const tasks=before.tasks.map(r=>r===entry?{...r,settings:{...r.settings,enabled}}:r);
        return rpc('persona.character.patch',{id:personaId,changes:editedCharacter(before,{...before,tasks},new Set()),requestId:crypto.randomUUID()});
      },t(remove?'任务已移除':enabled?'任务已启用':'已暂停'));
      if(remove&&ok)back();
    }finally{setChanging(false)}
  }
  const current =
    row.threads.find((w) => w.id === thread) ?? (row.orphan ? row.threads[0] : undefined);
  const worker = row.kind === 'worker' && !row.orphan;
  const editable = person && roleTasks.some((t: any) => t.id === row.id && t.type === row.type);
  return (
    <section className="board-detail">
      <PageHeading><div className="desk-title">
        <button className="board-back" onClick={() => requestNavigation(back)}>
          <Icon name="arrow" size={15} />
          {t('返回任务列表')}
        </button>
        {editable && <div className="row wrap">
          {row.item&&!row.inactive&&<Button secondary disabled={changing} onClick={()=>toggle()}>{t(row.item.enabled?'暂停任务':'启用任务')}</Button>}
          {row.canRemove&&!row.running&&!row.waiting&&<button className="text-button" disabled={changing} onClick={()=>toggle(true)}>{t('移除任务')}</button>}
          <Button secondary onClick={edit}>
            {t('编辑任务')}
          </Button>
        </div>}
      </div></PageHeading>
      {!worker && <h1>{boardTitle(row,t)}</h1>}
      {!worker && !row.orphan && row.threads.length > 0 && (
        <div className="thread-switch">
          <button aria-pressed={!current} onClick={() => setThread(undefined)}>
            {t('运行情况')}
          </button>
          <button aria-pressed={!!current} onClick={() => setThread(row.threads[0].id)}>
            {t('工作会话')}
          </button>
          {current && row.threads.length > 1 && (
            <select
              aria-label={t('工作会话')}
              value={current.id}
              onChange={(e) => setThread(e.target.value)}
            >
              {row.threads.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.title} · {new Date(w.updatedAt).toLocaleString()}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {current ? (
        <section>
          {current.error && <FailurePanel failure={(current as any).failure} />}
          {['running', 'waiting'].includes(current.state) && (
            <Button secondary onClick={() => act(() => rpc('work.cancel', { id: current.id }))}>
              {t('停止本次执行')}
            </Button>
          )}
          <ChatView
            key={current.id}
            {...{ data, act, setPage, openTask }}
            fixedConversationId={current.conversationId}
            surface="session"
            managedSettings
          />
        </section>
      ) : worker ? (
        <DelegationView {...{ data, act, personaId, setPage }} selectedTaskId={row.id} detailOnly />
      ) : (
        <>
          <AutomationView
            {...{ act, openTask, personaId, roleTasks }}
            only={row.type}
            focusId={row.id}
            detailOnly
          />
        </>
      )}
      {row.kind === 'worker' && (
          <TaskHistory
            act={act}
            type={row.type}
            id={current?.origin.id ?? row.id}
            personaId={personaId}
          />
      )}
    </section>
  );
}
