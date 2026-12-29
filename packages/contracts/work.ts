import { z } from 'zod';
import { id, reasoning } from './index.ts';
import { contextCompaction } from './compaction.ts';
import { outputTokenLimit } from './generation-limits.ts';

const optionalOutput = z.preprocess(
  value => value === '' || value === null ? undefined : value,
  outputTokenLimit.optional(),
);
/** Zero disables the total deadline; request/inactivity timeouts are independent. */
export const executionTimeoutMinutes = z.number().int().min(0)
  .refine(value => Number.isSafeInteger(value * 60000), 'Execution duration is outside numeric precision')
  .describe('Total execution limit in minutes. 0 means unlimited. Omit to inherit the companion setting.');
/** Shared by delegated work and automation-owned agent sessions. */
export const executionRequest = z.object({
  profileId: id.optional(),
  reasoning: reasoning.optional(),
  projectDirectory: z.string().optional(),
  workspaces: z.array(z.object({ path: z.string().min(1), write: z.boolean().default(false) })).max(20).optional(),
  write: z.boolean().optional(),
  fullAccess: z.boolean().optional(),
  terminal: z.boolean().optional(),
  timeoutMinutes: executionTimeoutMinutes.optional(),
  prompt: z.string().max(12000).optional(),
  toolPermissions: z.array(id).max(200).optional(),
  compaction: contextCompaction.optional(),
  maxOutputTokens: optionalOutput,
  workerRecall: z.boolean().optional(),
  contextBlocks: z.array(id).max(200).optional(),
}).strict();
// Legacy persisted settings may contain restrictions. The planning model cannot
// grant itself terminal access, unrestricted filesystem access or app tools.
export const plannedExecution=executionRequest.omit({toolPermissions:true,fullAccess:true,terminal:true});
export type ExecutionRequest = z.infer<typeof executionRequest>;
export const resultReporting = z.object({
  report: z.boolean().default(true),
  reportPrompt: z.string().max(10000).default(''),
  outputTargets: z.array(z.string().min(1)).max(20).optional(),
});
export type WorkOrigin = { type: string; id: string; name: string; owner: string };
export type WorkAuthority = {
  owner: string;
  taskType: string;
  taskId: string;
  permissions: string[];
  /** Operations intentionally projected into an external task host. */
  toolNames?:string[];
  memoryOperations?: string[];
  active: boolean;
  writeReady?: boolean;
  allowedSources?: string[];
  memoryReadRequired?: boolean;
  previousChangeIds?: string[];
  coreApproval?: { executor: string; payload: Record<string, unknown> };
};
