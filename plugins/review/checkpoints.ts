import { createHash } from 'node:crypto';
import { z } from 'zod';
import { invariant } from '../../packages/contracts/index.ts';
import type { Store } from '../../packages/kernel/store.ts';
import type { ReviewJob } from './index.ts';

export const candidateSchema = z.object({ title: z.string().min(1).max(160),
  text: z.string().min(1).max(12000), sources: z.array(z.string()).min(1).max(50) });
export type Candidate = z.infer<typeof candidateSchema> & { id: string; jobId: string; packetIndex: number;
  state: 'pending' | 'changed' | 'unchanged' | 'staged'; reason?: string; receipts?: string[] };
const packetKey = (job: ReviewJob, index: number) => JSON.stringify([job.id, index]);
export const candidateNamespace = (jobId: string) => 'review-candidates.' + jobId;
export function checkpoint(store: Store, job: ReviewJob, index: number, candidates: z.infer<typeof candidateSchema>[]) {
  return store.transaction(()=>writeCheckpoint(store,job,index,candidates));
}
// A resume can import several packet checkpoints and update their parent job.
// The caller owns the single synchronous transaction for all of them.
function writeCheckpoint(store:Store,job:ReviewJob,index:number,candidates:z.infer<typeof candidateSchema>[]) {
  invariant(index >= 0 && index < job.nextPacket, 'review_packet', '只能为已读取的材料建立检查点。');
  const allowed = new Set(job.packets[index].sources);
  invariant(candidates.every(row => row.sources.every(source => allowed.has(source))), 'review_sources', '候选来源不属于本段材料。');
  const fingerprint = createHash('sha256').update(JSON.stringify(candidates)).digest('hex');
  const key = packetKey(job, index);
  const old = store.document<{ fingerprint: string; ids: string[] }>('review-checkpoints', key);
  if (old) {
    invariant(old.fingerprint === fingerprint, 'review_checkpoint_conflict', '本段检查点已保存，请沿用已保存的候选，勿覆盖。');
    return old.ids;
  }
  const ids = [...new Set(candidates.map(value => {
      const id = createHash('sha256').update(JSON.stringify([job.id, index, value])).digest('hex').slice(0, 32);
      store.put(candidateNamespace(job.id), id, { ...value, id, jobId: job.id, packetIndex: index, state: 'pending' } satisfies Candidate);
      return id;
    }))];
  store.put('review-checkpoints', key, { fingerprint, ids });
  return ids;
}
export function readingComplete(store: Store, job: ReviewJob) {
  return job.nextPacket === job.packets.length && (!job.checkpointFlow ||
    job.packets.every((_, index) => index < job.checkpointFlow!.startPacket || !!store.document('review-checkpoints', packetKey(job, index))));
}
// A packet can have been fetched just before a disconnect without being checkpointed.
// For an old batch, preserve its reviewed drafts as candidates, never as confirmed writes.
export function resumeCheckpoint(store:Store, job:ReviewJob) {
  if (!job.checkpointFlow && job.nextPacket && job.drafts.length) {
    const packets=job.packets.slice(0,job.nextPacket);
    const groups=packets.map(()=>[] as z.infer<typeof candidateSchema>[]);
    for (const draft of job.drafts) {
      const index=packets.findIndex(p=>draft.sources.every(source=>p.sources.includes(source)));
      invariant(index>=0,'review_sources','原建议无法对应已读材料，请先核对来源。');
      groups[index].push(candidateSchema.parse(draft));
    }
    groups.forEach((group,index)=>writeCheckpoint(store,job,index,group));
    return { ...job,checkpointFlow:{startPacket:0} };
  }
  const start=job.checkpointFlow?.startPacket??job.nextPacket;
  for(let i=start;i<job.nextPacket;i++) {
    if (!store.document('review-checkpoints',packetKey(job,i))) return {...job,nextPacket:i};
  }
  return job;
}
export const candidatesFor = (store: Store, jobId: string) => store.documents<Candidate>(candidateNamespace(jobId))
  .sort((a, b) => a.packetIndex - b.packetIndex || a.id.localeCompare(b.id));
