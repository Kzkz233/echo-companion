import { workerModelChoice } from '../../packages/contracts/task-model.ts';
import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { projectRoot, within } from '../../packages/backends/project-root.ts';
import { invariant, EchoError } from '../../packages/contracts/index.ts';
import { workerSelection, type RoleToolGrants } from '../../packages/kernel/tool-access.ts';
import {
  workerTemplate,
  type ExecutionRequest,
  type DelegationPolicy,
  type WorkerTemplate,
} from './config.ts';
import type { Store } from '../../packages/kernel/store.ts';

export async function authorizeExecution(
  store: Store,
  personaId: string,
  mainProfileId: string | undefined,
  policy: DelegationPolicy,
  request: ExecutionRequest,
  nativeSandbox: (profileId:string)=>boolean=()=>false,
): Promise<WorkerTemplate> {
  const fixed = policy.selectionMode === 'fixed';
  const fixedId = policy.fixedProfileId || mainProfileId;
  invariant(!fixed || !request.profileId || request.profileId === fixedId,
    'worker_executor_fixed', '此伙伴已指定子任务执行器，请使用指定配置。');
  const { profileId, source } = workerModelChoice(request.profileId, mainProfileId, policy);
  invariant(
    profileId && (profileId === mainProfileId || policy.allowedProfileIds.includes(profileId)),
    'worker_model_grant',
    '所选执行模型未获伙伴授权。',
  );
  // Unrelated, offline roots (e.g. a disconnected drive) cannot invalidate
  // the selected directory. Resolve both sides before enforcing containment.
  const check = async (path: string, write: boolean) => {
    const canonical=projectRoot(await realpath(path),dirname(store.path));
    if(request.fullAccess)return canonical;
    for(const root of policy.workspaces){
      if(write&&!root.write)continue;
      const physical=await realpath(root.path).catch(()=>undefined);
      if(physical && within(physical,canonical)){
        projectRoot(physical,dirname(store.path));
        return canonical;
      }
    }
    throw new EchoError('worker_workspace_grant','子任务请求的目录超出伙伴授权范围。');
  };
  invariant(!request.fullAccess || policy.allowFullAccess, 'worker_full_access', '伙伴未授权委派本机完全访问。');
  const write = request.fullAccess || (request.write ?? false);
  const selected =
    request.projectDirectory ?? policy.workspaces.find((root) => !write || root.write)?.path ?? '';
  invariant(!write || selected || request.fullAccess, 'worker_workspace_grant', '修改文件需要一个获准写入的工作目录。');
  const projectDirectory = selected ? await check(selected, write) : '';
  const workspaces = await Promise.all(
    (request.workspaces ?? []).map(async (root) => ({
      path: await check(root.path, root.write),
      write: root.write,
    })),
  );
  invariant(
    !workspaces.some((root) => root.write) || write,
    'worker_workspace_grant',
    '附加目录写入需要启用本次任务的文件修改。',
  );
  // Native hosts confine read-only commands without requiring project writes.
  // An explicit denial survives revalidation; Pi's shell has no native sandbox.
  const native=nativeSandbox(profileId);
  const terminal=request.terminal ?? (native && policy.terminal && policy.approvals==='ask');
  invariant(
    !terminal || (policy.terminal && (native || write) && policy.approvals === 'ask'),
    'worker_terminal_grant',
    '此伙伴未允许所请求的终端执行。',
  );
  invariant(
    !write || policy.approvals === 'ask',
    'worker_approval_grant',
    '伙伴不允许审批执行，不能创建写入任务。',
  );
  const role = store.document<RoleToolGrants>('characters', personaId);
  const {ceiling,defaults}=workerSelection(store,role,policy);
  const toolPermissions = request.toolPermissions ?? defaults;
  invariant(
    toolPermissions.every((p) => ceiling.has(p)),
    'worker_tool_grant',
    '子任务请求的工具权限超出伙伴授权。',
  );
  const timeoutMinutes = request.timeoutMinutes ?? policy.timeoutMinutes;
  invariant(
    policy.timeoutMinutes === 0 || timeoutMinutes > 0 && timeoutMinutes <= policy.timeoutMinutes,
    'worker_timeout_grant',
    '子任务时限超过伙伴授权上限。',
  );
  return workerTemplate.parse({
    id: 'task',
    name: '子任务',
    ...request,
    reasoning: request.reasoning && request.reasoning !== 'inherit' ? request.reasoning : policy.defaultReasoning,
    contextBlocks: request.contextBlocks ?? policy.contextBlocks,
    compaction: request.compaction ?? policy.compaction,
    maxOutputTokens: request.maxOutputTokens ?? policy.maxOutputTokens,
    profileId,
    modelSource: source,
    terminal,
    projectDirectory,
    workspaces,
    write,
    approvals: policy.approvals,
    toolPermissions,
    timeoutMinutes,
  });
}
