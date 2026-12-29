import { useState } from 'react';
import { rpc } from './client.ts';
import { t } from './i18n.ts';
import { Button } from './ui.tsx';
import { ModelChoice } from './model-choice.tsx';
import { inferenceTasks } from '../../../packages/contracts/inference.ts';
import type { TaskModelReceipt } from '../../../packages/contracts/task-model.ts';

type Props = {
  run: { attempt?:number; recoveryMode?:'history'|'completion'; policy?:{report?:boolean}; id: string; personaId: string; runtimeVersion?: number; agentFinished?: boolean; mayRepairActions?: boolean; resumeModel?: TaskModelReceipt };
  act: (run: () => Promise<unknown>, message?: string) => unknown;
};
export function ReviewResume(props:Props) {
  const {run}=props;
  const key=JSON.stringify([run.id,run.attempt,run.recoveryMode,run.policy?.report,run.agentFinished,run.mayRepairActions,run.runtimeVersion]);
  return <ResumeForm key={key} {...props}/>;
}
function ResumeForm({run,act}:Props){
  const [selection,choose]=useState<'default'|'completion'|'history'>(run.recoveryMode??'default');
  const [profileId, setProfileId] = useState('');
  const closing=run.runtimeVersion===2 && run.agentFinished && !run.mayRepairActions;
  const expectedProfileId = closing ? undefined : profileId || run.resumeModel?.profileId;
  const locked=run.recoveryMode==='history';
  const completion=run.policy?.report!==false;
  const history=!closing&&!run.mayRepairActions;
  const mode=locked?'history':selection==='completion'&&completion?'completion':
    selection==='history'&&history?'history':'default';
  return <div className="stack">
    {locked?<small>{t('历史补整理 · 不更新当前关切，不发送汇报')}</small>:
      <label className="field"><span>{t('续跑方式')}</span>
        <select aria-label={t('续跑方式')} value={mode} onChange={e=>choose(e.target.value as typeof mode)}>
          <option value="default">{t('沿用任务的汇报设置')}</option>
          {completion&&<option value="completion">{t('仅在完成时汇报')}</option>}
          {history&&<option value="history">{t('补整理历史材料，不更新当前关切或补发汇报')}</option>}
        </select>
      </label>}
    {!closing&&<details><summary>{t('续跑模型')} · {run.resumeModel?.model||t('未配置')}</summary>
      <ModelChoice label="续跑模型" taskId={inferenceTasks.review} personaId={run.personaId}
        value={profileId} onChange={setProfileId} inheritLabel="沿用任务模型"
        inheritValue={run.resumeModel?.profileId ?? ''} showInheritedModel />
    </details>}
    <div><Button secondary disabled={!closing&&!expectedProfileId} onClick={()=>act(
      ()=>rpc('review.resume',{id:run.id,confirmed:true,recoveryMode:mode,...(!closing&&{profileId:profileId||undefined,expectedProfileId})}),
      t('已请求续跑'))}>{t(closing?'继续收尾':'从断点续跑')}</Button></div>
  </div>;

}
