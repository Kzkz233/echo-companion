import { automationProgress } from '../../../packages/contracts/automation-progress.ts';
import type { DecisionQueue } from './decision-queue.ts';
import type { AutomationType, AutomationItem } from '../../../packages/kernel/automation.ts';
import type { WorkSession } from '../../../packages/kernel/work-sessions.ts';
import { taskPresentation } from '../../../packages/contracts/tasks.ts';

type Thread = Omit<WorkSession, 'state'> & { state: WorkSession['state'] | 'waiting' };
type Person = { id: string; mainConversationId?: string; taskIds?: { id: string; type: string }[] };
type Snapshot = {
  workSessions: Thread[];
  characters: Person[];
  conversations: { id: string; busy?: boolean; personaId: string }[];
  characterActivities: Record<string, { enabled: boolean }>;
};
export function companionStatus(data: Snapshot, id: string, queue: DecisionQueue) {
  const main = data.characters.find((c) => c.id === id)?.mainConversationId;
  const threads = data.workSessions.filter((w) => w.personaId === id);
  const request = queue.requests.find((r) => r.personaId === id);
  const awaiting = !!request;
  const busy = data.conversations.some((c) => c.id === main && c.busy);
  const running = threads.filter((w) => w.state === 'running');
  const off = data.characterActivities[id]?.enabled === false;
  const label = off
    ? '已停用'
    : request
      ? request.status
      : busy
        ? '正在回复'
        : running.length
          ? '执行中'
          : '空闲';
  return { main, threads, awaiting, busy, running, off, label };
}
export type Job = {
  id: string;
  personaId: string;
  goal: string;
  state: string;
  updatedAt?: string;
  lifetime?: 'once' | 'continuous';
  lifecycle?: 'active' | 'paused' | 'ended';
  acceptanceStatus?: string;
  workerConversationId: string;
};
export type Assignment = {
  key: string;
  id: string;
  name: string;
  type: string;
  typeName: string;
  kind: 'automation' | 'worker';
  label: string;
  threads: Thread[];
  item?: AutomationItem;
  canRemove?:boolean;
  inactive: boolean;
  attention: boolean;
  running: boolean;
  waiting: boolean;
  queued?: boolean;
  orphan?: boolean;
  lifetime: 'once' | 'continuous';
  updatedAt?: string;
};
const urgency = (row: Assignment) =>
  row.waiting ? 0 : row.attention ? 1 : row.running ? 2 : row.inactive ? 5 : row.item?.enabled===false ? 4 : 3;

// The unit of navigation is a task, not a run. One recurring task can own
// a persistent session or many per-run sessions, including after a restart.
export function companionTasks(data: Snapshot, id: string, types: AutomationType[], jobs: Job[]) {
  const owner = data.characters.find((c) => c.id === id);
  const threads = data.workSessions.filter((w) => w.personaId === id);
  const off = data.characterActivities[id]?.enabled === false;
  const rows: Assignment[] = [];
  const claimed = new Set<string>();
  const match = (type: string, key: string) =>
    threads
      .filter((w) => w.origin.type === type && w.origin.id === key)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  for (const type of types) {
    if (type.scope !== 'character') continue;
    for (const item of type.items) {
      const who = item.personaId ?? item.settings?.personaId;
      if (who ? who !== id : !owner?.taskIds?.some((t) => t.id === item.id && t.type === type.id))
        continue;
      const children = match(type.id, item.id);
      children.forEach((w) => claimed.add(w.id));
      rows.push({
        key: type.id + ':' + item.id,
        id: item.id,
        name: item.name,
        canRemove: type.canRemove,
        type: type.id,
        typeName: type.name,
        kind: 'automation',
        item,
        threads: children,
        ...automationProgress(item,children,off),
        updatedAt: item.lastAt ?? children[0]?.updatedAt,
      });
    }
  }
  for (const job of jobs.filter((j) => j.personaId === id)) {
    const children = match('delegation', job.id);
    children.forEach((w) => claimed.add(w.id));
    const { ended, label } = taskPresentation(job);
    const waiting =
      job.state === 'waiting' ||
      (job.state === 'running' && children.some((w) => w.state === 'waiting'));
    const running = !waiting && job.state === 'running';
    const attention =
      !ended &&
      (job.state === 'failed' ||
        job.state === 'unknown' ||
        (job.state === 'completed' && job.acceptanceStatus !== 'accepted'));
    rows.push({
      key: job.id,
      id: job.id,
      name: job.goal,
      type: 'delegation',
      typeName: '任务委派',
      kind: 'worker',
      queued: job.state === 'queued',
      threads: children,
      inactive: ended,
      waiting,
      running,
      attention,
      label: waiting ? '等待确认' : label,
      lifetime: job.lifetime ?? 'once',
      updatedAt: job.updatedAt ?? children[0]?.updatedAt,
    });
  }
  for (const w of threads.filter((w) => !claimed.has(w.id))) {
    const running = w.state === 'running',
      waiting = w.state === 'waiting';
    const attention = w.state==='unknown';
    rows.push({
      key: w.id,
      id: w.id,
      name: w.title,
      type: w.origin.type,
      typeName: w.origin.name,
      kind: 'worker',
      threads: [w],
      orphan: true,
      inactive: !running && !waiting && !attention,
      running,
      waiting,
      attention,
      label: waiting ? '等待确认' : running ? '执行中' : attention ? '结果待核对' : w.state==='failed'?'执行失败':'已归档',
      lifetime: w.persistent === false ? 'once' : 'continuous',
      updatedAt: w.updatedAt,
    });
  }
  return rows.sort(
    (a, b) =>
      urgency(a) - urgency(b) ||
      (a.item?.nextAt ?? Infinity) - (b.item?.nextAt ?? Infinity) ||
      (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
  );
}

export type TaskSection = 'all' | 'paused' | 'review' | 'active' | 'rules' | 'history';
export function boardTitle(row:Pick<Assignment,'name'|'item'>,translate:(s:string)=>string){
  const display=row.item?.display;
  return display?[translate(display.label),display.detail].filter(Boolean).join(' · '):row.name;
}
export type BoardRow = Assignment & { personaId?: string; statusPage?: string };

// The rule and its current run are two views of the same item. A sleeping
// trigger never counts as work. An outstanding decision is not a running job.
export function inSection(row: BoardRow, section: TaskSection) {
  if (section === 'history') return row.inactive;
  if (row.inactive) return false;
  if (section==='all') return true;
  if (section==='review') return row.attention || !!row.item?.unfinishedCount;
  if (section==='paused') return !!row.item && !row.item.enabled;
  if (section === 'rules') return row.kind === 'automation' || row.lifetime === 'continuous';
  return row.waiting || row.running || row.queued || row.attention;
}
export function workBoard(data: Snapshot, types: AutomationType[], jobs: Job[]): BoardRow[] {
  const rows: BoardRow[] = data.characters.flatMap((person) =>
    companionTasks(data, person.id, types, jobs).map((r) => ({ ...r, personaId: person.id })),
  );
  for (const type of types.filter((type) => type.scope === 'workspace'))
    for (const item of type.items) {
      rows.push({
        key: type.id + ':' + item.id,
        id: item.id,
        name: item.name,
        type: type.id,
        typeName: type.name,
        kind: 'automation',
        item,
        threads: [],
        ...automationProgress(item),
        statusPage: type.statusPage,
        updatedAt: item.lastAt,
      });
    }
  return rows.sort(
    (a, b) => urgency(a) - urgency(b) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
  );
}
