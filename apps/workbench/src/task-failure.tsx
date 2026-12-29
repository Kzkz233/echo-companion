import { modelSources } from './task-model-details.tsx';
import { AppTime } from './message-time.tsx';
import { useEffect, useState } from 'react';
import { recovery, failedTaskRuns, type FailedTaskRun, type TaskFailure } from '../../../packages/contracts/task-failure.ts';
import { useApp } from './workbench-context.ts';
import { rpc } from './client.ts';
import { t } from './i18n.ts';
import { Button } from './ui.tsx';

const stages = { execution:'任务执行', compaction:'上下文压缩', handoff:'主会话接棒', finalization:'整理收尾' };
export function FailurePanel({ failure }: { failure: TaskFailure }) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState('');
  async function check() {
    setPending(true); setFeedback('');
    try {
      const r = await rpc('connections.test', {id:failure.connectionId, generation:false});
      setFeedback(r.verified==='acp'? t(r.detail || (r.ok?'工作端已连接，未测试模型生成。':'工作端不可用')) :
        r.ok && r.verified === 'upstream' ? t('已连通模型目录。推理结果可在续跑后核对。') : t(r.detail || (r.ok?'连接可用':'无法验证模型目录。')));
    } catch (e) { setFeedback((e as Error).message); }
    finally { setPending(false); }
  }
  const [reason, next] = recovery[failure.category] ?? recovery.other;
  const { openSettings,data } = useApp() ?? {};
  const connection=data?.connections?.find((c:any)=>c.id===failure.connectionId);
  const worker=connection?.deployment==='harness'||data?.inference?.adapters?.some((a:any)=>a.id===connection?.adapterId&&a.workerOnly);
  const destination=worker?'workers':connection?.purposes?.length&&!connection.purposes.includes('generation')?'plugin-models':'resources';
  const connectionIssue = ['network','timeout','upstream','auth','quota','rate','protocol'].includes(failure.category);
  return <div className="stack">
    <strong>{t(stages[failure.stage])} · {t(reason)}</strong>
    <span>{t(next)}</span>
    <details><summary>{t('错误详情')}</summary>
    {failure.model && <small>{[failure.model, failure.connectionName, failure.protocol, failure.modelSource && t(modelSources[failure.modelSource])].filter(Boolean).join(' · ')}</small>}
    <p className="readable-pre">{failure.error}</p></details>
    <div className="row wrap">
      {connectionIssue && failure.connectionId && <Button secondary disabled={pending} onClick={check}>{t(worker?'启动一次并检查':'检查模型连接')}</Button>}
      {openSettings && (worker || connectionIssue || failure.category==='reasoning' || failure.category==='limit') &&
        <Button secondary onClick={()=>openSettings(destination)}>{t(worker?'打开工作端设置':'打开模型设置')}</Button>}
    </div>
    {feedback && <p role="status">{feedback}</p>}
  </div>;
}

export function TaskCheckpoints({ owner, operation, taskId, personaId }: {
  owner: string; operation: string; taskId: string; personaId?: string;
}) {
  const [rows, setRows] = useState<FailedTaskRun[]>([]);
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    let sequence = 0;
    if (!operation.startsWith(owner + '.')) return;
    const load = async () => {
      const seq = ++sequence;
      try {
        const result = failedTaskRuns.parse(await rpc(operation, {taskId, personaId}));
        if (active && seq === sequence) { setRows(result); setIssue(''); }
      } catch (e) { if (active && seq === sequence) setIssue((e as Error).message); }
    };
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (event:Event) => {
      const name = (event as CustomEvent).detail.type;
      if (name.startsWith(owner+'.') || name === 'run.completed') timer ??= setTimeout(() => {timer = undefined; void load();}, 200);
    };
    window.addEventListener('echo-event', update);
    return () => { active = false; clearTimeout(timer); window.removeEventListener('echo-event', update); };
  }, [owner, operation, taskId, personaId, revision]);
  async function resume(row: FailedTaskRun) {
    const checkpoint = row.checkpoint;
    if (!checkpoint?.resumeOperation?.startsWith(owner + '.') || busy) return;
    setBusy(row.id); setIssue('');
    try {
      await rpc(checkpoint.resumeOperation, {id:row.id, confirmed:true, expectedProfileId:checkpoint.expectedProfileId});
      refresh(n => n + 1);
    } catch(e) { setIssue((e as Error).message); }
    finally { setBusy(''); }
  }
  if (!rows.length && !issue) return null;
  return <section className="task-run-history"><h2>{t('中断的运行')}</h2>
    {issue && <p role="alert">{issue}</p>}
    {rows.map(row => <article className="card stack" key={row.id}>
      <strong><AppTime at={row.createdAt}/></strong>
      <FailurePanel key={row.id + row.failure.error + row.failure.connectionId} failure={row.failure}/>
      {row.checkpoint && <div className="row wrap">
        <span>{t('已保存进度')} · {row.checkpoint.completed} / {row.checkpoint.total}</span>
        {row.checkpoint.resumeOperation?.startsWith(owner + '.') && <Button secondary disabled={!!busy} onClick={() => resume(row)}>{t('从断点续跑')}</Button>}
      </div>}
    </article>)}
  </section>;
}
