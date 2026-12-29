import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { invariant, type AgentPrincipal } from '../contracts/index.ts';
import type { WorkAuthority } from '../contracts/work.ts';
import type { Registry } from './registry.ts';
import type { Store } from './store.ts';

// Mirror only the task owner's selected agent operations into a native host.
// Never accept a principal, permission set or job identifier from the host.
export function workBridge(
  store: Store,
  registry: Registry,
  permissions: (p: AgentPrincipal) => Set<string>,
  principal: AgentPrincipal,
  signal: AbortSignal,
  url: string,
  ticket: string,
) {
  const { conversationId, runId } = principal;
  const current = () => store.document<WorkAuthority>('work-authorities', conversationId);
  const initial = current();
  if (!initial?.active || !initial.toolNames?.length) return;
  const methods = new Set(initial.toolNames);
  function scope() {
    signal.throwIfAborted();
    const grant = current(),
      run = runId && store.run(runId);
    invariant(
      grant?.active &&
        grant.owner === initial?.owner &&
        grant.taskId === initial.taskId &&
        run &&
        run.state === 'running' &&
        run.conversationId === conversationId,
      'work_inactive',
      '工作会话已结束。',
    );
    const caller = { ...principal, kind: 'agent' as const, permissions: permissions(principal) };
    return {
      caller,
      tools: registry
        .list(caller, true)
        .filter(
          (op) =>
            methods.has(op.name) &&
            grant.toolNames?.includes(op.name) &&
            grant.permissions.includes(op.permission),
        ),
    };
  }
  const name = (key: string) => key.replaceAll('.', '_');
  // The permission check and actual dispatch must resolve the same unique
  // operation. Re-evaluate the live grant on both sides of the process boundary.
  function resolve(tool: string) {
    const { tools, caller } = scope();
    const matches = tools.filter((op) => name(op.name) === tool);
    return { caller, operation: matches.length === 1 ? matches[0] : undefined };
  }
  const bundled = import.meta.url.endsWith('.mjs');
  const args = bundled
    ? [fileURLToPath(new URL('./work-tools.mjs', import.meta.url))]
    : [
        '--import',
        import.meta.resolve('tsx'),
        fileURLToPath(new URL('../../apps/cli/work-tools.ts', import.meta.url)),
      ];
  return {
    server: {
      name: 'echo',
      command: process.execPath,
      args,
      env: [
        { name: 'ECHO_WORK_URL', value: url },
        { name: 'ECHO_WORK_TICKET', value: ticket },
      ],
    },
    allows: (tool: string) => {
      try {
        return !!resolve(tool).operation;
      } catch {
        return false;
      }
    },
    call: async (method: string, raw: unknown) => {
      if (method === 'work.tools')
        return scope().tools.map((op) => ({
          name: name(op.name),
          description: op.description,
          inputSchema: op.toolInputSchema ?? z.toJSONSchema(op.input, { io: 'input' }),
        }));
      invariant(method === 'work.call', 'work_method', '任务凭据不能访问普通命令。');
      const { tool, input } = z
        .strictObject({ tool: z.string(), input: z.record(z.string(), z.unknown()) })
        .parse(raw);
      const { caller, operation } = resolve(tool);
      invariant(operation, 'work_permission', '本次任务未授权此操作。');
      return registry.call(operation.name, input, caller, signal);
    },
  };
}
