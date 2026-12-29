import { z } from 'zod';
import { id } from './index.ts';

export const failureCategory = z.enum([
  'network', 'timeout', 'auth', 'quota', 'rate', 'upstream', 'limit', 'checkpoint',
  'protocol', 'reasoning', 'access', 'other',
]);
export type FailureCategory = z.infer<typeof failureCategory>;

// Descriptions are safe to share with a companion. A suggested next step
// is not permission to retry an operation or to change a saved setting.
export const recovery = {
  network: ['无法连接模型服务', '检查网络或代理，恢复后再继续。'],
  timeout: ['模型服务没有及时响应', '先核对已完成的部分，再决定是否继续。'],
  rate: ['服务暂时限制了请求频率', '稍后再继续。'],
  upstream: ['模型服务暂时不可用', '等服务恢复后再继续。'],
  quota: ['模型服务额度不足', '检查服务额度，或改用已配置的其他模型。'],
  auth: ['模型服务拒绝了访问', '检查模型连接的登录状态或密钥。'],
  reasoning: ['模型不支持当前的推理设置', '检查任务和模型设置，选择支持的档位。'],
  access: ['任务所需的访问范围不可用', '核对工作目录和已有权限。'],
  limit: ['本次处理超出模型限制', '缩小单次处理范围，或调整模型设置。'],
  checkpoint: ['任务还有未完成的步骤', '先查看已保存的进度。'],
  protocol: ['模型无法接续工具结果', '检查模型接口设置，先核对已执行的操作。'],
  other: ['任务未能完成', '查看运行记录，核对已完成的部分。'],
} as const satisfies Record<FailureCategory, readonly [string, string]>;

export const taskFailure = z.object({
  stage: z.enum(['execution', 'compaction', 'handoff', 'finalization']),
  category: failureCategory,
  error: z.string(),
  model: z.string().optional(),
  protocol: z.string().optional(),
  modelSource: z.enum(['task','main','resume','legacy','binding','policy']).optional(),
  connectionId: id.optional(),
  connectionName: z.string().optional(),
});
export type TaskFailure = z.infer<typeof taskFailure>;

// Plugins expose saved checkpoints through their own read and write operations.
export const failedTaskRuns = z.array(z.object({
  id, createdAt: z.string(), failure: taskFailure,
  checkpoint: z.object({
    completed: z.number().int().nonnegative(), total: z.number().int().nonnegative(),
    resumeOperation: id.optional(), expectedProfileId: id.optional(),
  }).optional(),
}));
export type FailedTaskRun = z.infer<typeof failedTaskRuns>[number];

