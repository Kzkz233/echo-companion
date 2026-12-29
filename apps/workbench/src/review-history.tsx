import { useEffect, useState } from 'react';
import { useApp } from './workbench-context.ts';
import { AppTime } from './message-time.tsx';
import { FailurePanel } from './task-failure.tsx';
import { ReviewResume } from './review-resume.tsx';
import { ReviewCandidates } from './review-candidates.tsx';
import { TaskModelDetails } from './task-model-details.tsx';
import { rpc } from './client.ts';
import { t } from './i18n.ts';
import { Button } from './ui.tsx';

export function ReviewHistory({ id, personaId }: { id: string; personaId?: string }) {
  const { act,data } = useApp();
  const [reviewRuns, set] = useState<any[]>([]);
  const [issue, error] = useState(false);
  useEffect(() => {
    let tick = 0;
    const load = () => {
      const i = ++tick;
      void rpc<any[]>('review.list', { taskId: id, personaId })
        .then((v) => {
          if (tick === i) {
            set(v);
            error(false);
          }
        })
        .catch(() => {
          if (tick === i) error(true);
        });
    };
    const refresh = (e: Event) => {
      if (/^(review\.|binding\.|inference\.|connection.ready)/.test((e as CustomEvent).detail.type))
        load();
    };
    load();
    window.addEventListener('echo-event', refresh);
    return () => {
      tick++;
      window.removeEventListener('echo-event', refresh);
    };
  }, [id, personaId]);
  if (issue) return <p role="alert">{t('部分动态暂时不可用')}</p>;
  if (!reviewRuns.length) return null;
  const busy=reviewRuns.some(row=>['running','pending'].includes(row.state));
  return (
    <section className="task-run-history">
      <h2>{t('历次运行')}</h2>
      {reviewRuns.map((run) => (
        <article key={run.id} className="card">
          <strong>
            <AppTime at={run.createdAt} />
          </strong>
          <span> · {t(run.state==='running'&&data.workSessions.some((s:any)=>s.conversationId===run.workerConversationId&&s.state==='waiting')?'等待确认':run.state)}</span>
          {run.failure?<FailurePanel failure={run.failure}/>:<p>{run.report ?? run.error ?? run.notes}</p>}
          <p>
            {run.nextPacket} / {run.totalPackets}
          </p>
          {run.taskModel && <TaskModelDetails model={run.taskModel} />}
          {!busy && run.state === 'paused' && <ReviewResume run={run} act={act} />}
          {run.checkpointFlow && <ReviewCandidates jobId={run.id} />}
          {run.state === 'completed' && !run.applied && (
            <Button
              secondary
              onClick={() => act(() => rpc('review.apply', { id: run.id, confirmed: true }))}
            >
              {t('应用整理建议')}
            </Button>
          )}
        </article>
      ))}
    </section>
  );
}
