import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { invariant } from '../../packages/contracts/index.ts';
import type { Connection } from '../../packages/contracts/inference.ts';
import { AcpBackend } from '../../packages/backends/acp.ts';
import { workerPlugin } from '../../packages/backends/worker-plugin.ts';
import type { WorkerCli } from '../../packages/kernel/cli-access.ts';
import type { Router } from '../../packages/kernel/router.ts';
import type { WorkerLaunches } from '../../packages/kernel/worker-launches.ts';
import manifest from './echo-plugin.json' with { type: 'json' };

const args = ['acp', '--sandbox', '--disable-telemetry'];
const compatible = (input: unknown) =>
  Array.isArray(input) && input.length === args.length && args.every((v, i) => v === input[i]);
const installed = () =>
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');

// Adopt only Echo's former shortcut. A hand-written ACP command stays custom.
export function adoptAntigravity(c: Connection, command = installed()) {
  if (
    !command ||
    c.adapterId !== 'worker-acp.provider' ||
    typeof c.config.command !== 'string' ||
    normalize(c.config.command) !== normalize(command) ||
    !compatible(c.config.args)
  )
    return;
  return { ...c, adapterId: manifest.id + '.provider' };
}

export function antigravityPlugin(
  root: string,
  router: Router,
  launches: WorkerLaunches,
  cli: WorkerCli,
  known: (p:import('../../packages/contracts/index.ts').Profile)=>boolean=()=>false,
) {
  const command = installed();
  return workerPlugin(
    manifest,
    router,
    launches,
    () =>
      new AcpBackend(
        root,
        {
          kind: 'agy',
          async launch(p) {
            invariant(
              isAbsolute(p.command) && statSync(p.command, { throwIfNoEntry: false })?.isFile(),
              'agy_missing',
              '请先安装 Antigravity CLI，或选择已安装的程序。',
            );
            invariant(compatible(p.args), 'agy_args', 'Antigravity 使用固定的沙箱启动参数。');
            return { command: p.command, args: [...args] };
          },
          // Preserve this command's original local CLI grant (including a prior revocation).
        },
        (p, request) => cli(p, request, 'acp'),
      ),
    {
      installed:(p,program)=>!!command && normalize(program)===normalize(command) && normalize(p.command)===normalize(command) && compatible(p.args) && known(p),
      catalog: {
        command: command || undefined,
        fixedArgs: args,
        defaultModel: 'default',
        launchPresets:
          command && existsSync(command) ? [{ name: 'Antigravity (AGY)', command, args }] : [],
      },
    },
  );
}
