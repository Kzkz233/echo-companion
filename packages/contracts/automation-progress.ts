import type { AutomationItem } from '../kernel/automation.ts';

const progressLabels = {
  manual:'需手动启动',unconfigured:'需设置启动方式',changed:'启动配置已变',missing:'工作端不可用',
  waiting: '等待触发', running:'执行中', decision:'等待确认', offline:'伙伴已停用',
  failed:'执行失败', cancelled:'已取消', paused:'已暂停', unavailable:'当前不可用',
  completed:'已完成', unknown:'结果待核对', skipped:'已错过', ended:'已结束',
} as const;
// A stored trigger can outlive its worker or plugin. It isn't a promise to run.
export function hasNextRun(item?: AutomationItem):item is AutomationItem & {nextAt:number}{
  return !!item?.nextAt && item.enabled && !item.launchIssue && !item.suspendedByCharacter &&
    item.state!=='unavailable' && item.state!=='paused' && !item.needsReconciliation;
}
// Consuming a schedule is not evidence of success.
export function automationProgress(item: AutomationItem, threads: {state:string}[]=[], off=false) {
  const waiting=!!item.waitingForUser || threads.some(w=>w.state==='waiting');
  const running=!waiting && (item.state==='running'||threads.some(w=>w.state==='running'));
  const paused=!!item.suspendedByCharacter||off;
  const once=item.settings?.mode==='once';
  const settled=item.lastOutcome;
  const unknown=!!item.needsReconciliation || settled==='unknown'||threads.some(w=>w.state==='unknown');
  const failed=settled==='failed'||item.state==='failed'||(!settled && !!item.lastFailedExecutionAt);
  const ended=once && !item.enabled && !!item.lastAt;
  const startup=item.enabled && !paused && !ended ? item.launchIssue:undefined;
  const state=waiting?'decision':running?'running':unknown?'unknown':paused?'offline':
    startup?startup:failed?'failed':settled==='cancelled'?'cancelled':item.state==='unavailable'?'unavailable':
    settled==='skipped'?'skipped':ended?(settled==='completed'||item.state==='completed'?'completed':'ended'):
    item.state==='completed'?'completed':!item.enabled?'paused':item.state;
  const attention=unknown||!!startup||(!paused && !running && !waiting && (
    (item.enabled||ended) && ['failed','unavailable'].includes(state) || !!item.unfinishedCount));
  const inactive=!running && !waiting && !attention && (ended || item.state==='completed'&&!item.enabled);
  return {state,label:progressLabels[state],waiting,running,attention,inactive,lifetime:once?'once' as const:'continuous' as const};
}
