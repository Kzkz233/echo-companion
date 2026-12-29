import { z } from 'zod';

const key = z.string().min(1).max(200);
export const outputTargets = z
  .array(key)
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length);
export const outputTask = z.object({ type: key, id: key });
export const channelTextMode = z.enum(['auto', 'combined']);
export type ChannelTextMode = z.infer<typeof channelTextMode>;
export const replySubmission = z.object({
  targetId: key,
  imageKey: key.optional().describe('可选。随该目标的回复发送一张目录中的图片。'),
  phase: z.enum(['progress', 'final']).describe('每个目标每阶段只能提交一次。尚有正文待发送时用 progress；final 必须包含该目标的完整答复，提交后不能追加。'),
  title: z.string().trim().min(1).max(200).optional(),
  attachmentIds: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(4).optional(),
  messages: z.array(z.string().trim().min(1).max(20000)).min(1).max(3)
    .describe('要分条发送时，把全部分段放在这一个数组里；不要为同一目标反复调用 final。'),
}).strict();
export type ReplySubmission = z.infer<typeof replySubmission>;
export const outputTarget = z.object({
  id: key,
  label: z.string().max(200),
  revision: z.string().max(200),
  ready: z.boolean().default(true),
  issue: z.string().max(500).optional(),
  portable: z.boolean().default(false),
  selectable: z.boolean().optional(),
  supportsImages: z.boolean().default(false),
  supportsFiles: z.boolean().optional(),
  presentation: z.enum(['bubble', 'external']).optional(),
  style: key.optional(),
  initialStyle: z.string().max(600).optional(),
  legacySources: z.array(z.string()).default([]),
});
export const deliveryPlan = z.object({
  audience: z.object({ conversationId:key, personaId:key }).optional(),
  targets: z.array(outputTarget.extend({ provider: key, owner: key })).max(20),
  source: z.string().min(1).max(100),
  task: outputTask.optional(),
  replyTo: z.string().min(1).max(300).optional(),
});
export const outputEnvelope = z.object({
  id: key,
  personaId: key,
  conversationId: key,
  messageId: key.optional(),
  text: z.string().max(100000),
  title: z.string().max(200).optional(),
  parts: replySubmission.shape.messages.optional(),
  attachmentIds: replySubmission.shape.attachmentIds,
  plan: deliveryPlan,
});
export const deliveryResult = z.object({
  state: z.enum(['delivered', 'queued', 'failed', 'unknown', 'skipped', 'closed']),
  reason: z.string().max(1000).optional(),
  receipt: z.unknown().optional(),
});
export const deliveryRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), personaId: key, conversationId: key, isReply: z.boolean().optional() }),
  z.object({
    action: z.enum(['deliver', 'inspect']),
    targetId: key,
    revision: key,
    envelope: outputEnvelope,
    idempotencyKey: key,
  }),
]);
export type DeliveryPlan = z.infer<typeof deliveryPlan>;
// Only these fields authorize a destination. Availability, labels and presentation
// are read again for each handoff and may change without changing the request.
export function deliveryIdentity(plan: DeliveryPlan, recipient?: DeliveryPlan['audience']) {
  const audience = plan.audience ?? recipient;
  const targets = plan.targets.map(t => [t.id, t.owner, t.provider, t.revision])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return [plan.source, plan.task && [plan.task.type, plan.task.id], plan.replyTo,
    audience && [audience.conversationId, audience.personaId], targets];
}
export type OutputEnvelope = z.infer<typeof outputEnvelope>;
export type OutputTarget = z.infer<typeof outputTarget>;
export type DeliveryResult = z.infer<typeof deliveryResult>;
export const deliveryPoint = 'core.outputs.targets@1';
