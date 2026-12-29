import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { existsSync } from 'node:fs';
import type { Profile } from '../contracts/index.ts';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { WorkerCli } from '../kernel/cli-access.ts';
import { dshPolicyPlugin } from './dsh-policy.ts';
import { invariant, type Backend } from '../contracts/index.ts';
import type { Store } from '../kernel/store.ts';
import { AcpBackend } from './acp.ts';
import { CodexAccount } from './codex-account.ts';
import { installedStoreRoots, resolveCodexCommand } from './codex-command.ts';
import { dshPatchEntries, resolveDshBaseUrl, serializeDshPatch } from './dsh-provider.ts';

// Old releases used the same DSH executable with a different profile switch.
// Adopt only the installed preset, never a command supplied by an import.
export async function localCodex(p:Profile,program:string) {
  return process.platform==='win32' && /^codex(\.exe)?$/i.test(p.command) &&
    (p.args.length===0 || p.args.length===1 && p.args[0]==='app-server') &&
    (await installedStoreRoots(process.env)).some(dir=>join(dir,'app','resources','codex.exe')===program);
}
export function localDsh(p:Profile,program:string,runtime:string) {
  const base=process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA,'Programs','DeepSeek Harness');
  return !!base && program===join(base,'DeepSeek Harness.exe') && p.command===program && p.args.length===3 &&
    normalize(p.args[0])===join(base,'resources','app.asar','dsh','node_modules','@deepseek-ai','dsh','lib','bin.js') &&
    p.args[1]==='--profile' && ['acp','sdk-minimal'].includes(p.args[2]) &&
    existsSync(join(runtime,'harnesses','dsh',p.connectionId!,'acp'));
}

// Account operations stay on the original login service; turns and progress use ACP.
export function codexPort(root: string, store: Store, access?:WorkerCli): Backend {
  const accounts = new CodexAccount(root);
  const backend = new AcpBackend(root, {
    kind: 'codex',
    nativeSandbox: true,
    legacy(session) {
      const old = store.document<{ nativeId?: string; admitted: boolean }>(
        'codex-sessions',
        session,
      );
      if (!old) return session;
      invariant(
        !old.admitted || old.nativeId,
        'acp_unconfirmed',
        '既有任务没有确认会话编号，请先核对结果。',
      );
      return old.nativeId;
    },
    async launch(p, _cwd, _session, permissions) {
      const write = permissions?.codex.sandbox === 'workspace-write';
      const home = join(root, 'harnesses', 'codex', p.connectionId ?? p.id);
      await mkdir(home, { recursive: true });
      const resolved = await resolveCodexCommand(p.command, []);
      invariant(!resolved.args.length, 'codex_binary', '请指定 Codex 原生可执行文件。');
      invariant(
        !p.args.length || (p.args.length === 1 && p.args[0] === 'app-server'),
        'codex_args',
        '旧启动参数需要重新确认。',
      );
      const entry = createRequire(import.meta.url).resolve('@agentclientprotocol/codex-acp');
      return {
        command: process.execPath,
        args: [entry],
        env: {
          CODEX_HOME: home,
          CODEX_SQLITE_HOME: home,
          CODEX_PATH: resolved.command,
          INITIAL_AGENT_MODE: write ? 'workspace-write' : 'read-only',
          NO_BROWSER: '1',
        },
      };
    },
  },access);
  const close = backend.close.bind(backend);
  return Object.assign(backend, {
    authenticate: accounts.authenticate.bind(accounts),
    releaseConnection: accounts.releaseConnection.bind(accounts),
    async close() {
      await Promise.all([close(), accounts.close()]);
    },
  });
}
export function dshPort(
  root: string,
  store: Store,
  getSecret: (ref: string) => Promise<string | undefined>,
  access?:WorkerCli,
): Backend {
  return new AcpBackend(root, {
    kind: 'dsh',
    nativeSandbox: true,
    legacy(session) {
      const old = store.document<{ admitted: boolean }>('dsh-sessions', session);
      return old ? undefined : session;
    },
    async launch(p, cwd, _session, permissions) {
      const home = join(root, 'harnesses', 'dsh', p.connectionId ?? p.id, 'acp');
      await mkdir(home, { recursive: true });
      const key = p.apiKeyRef ? await getSecret(p.apiKeyRef) : '';
      const provider = p.provider || 'deepseek-official';
      const env: NodeJS.ProcessEnv = { DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1' };
      const args = [...p.args],
        index = args.indexOf('--profile');
      if (index >= 0) args.splice(index, 2);
      invariant(
        args.length === 0 || (args.length === 1 && /[\\/]lib[\\/]bin\.js$/i.test(args[0])),
        'dsh_args',
        '旧启动参数需要重新确认。',
      );
      args.push('--profile', 'acp');
      if (provider === 'deepseek-official') {
        if (key) env.DEEPSEEK_API_KEY = key;
        env.DEEPSEEK_BASE_URL = resolveDshBaseUrl(provider, p.endpoint);
      } else if (key) env.ECHO_DSH_API_KEY = key;
      const entries = dshPatchEntries(p);
      if (permissions)
        entries.push({
          id: 'permission',
          config: {
            presets: {
              'read-only': { sandbox: 'read-only', approval: 'ask' },
              'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
            },
            defaultPreset: permissions.acp?.sandbox ?? (permissions.pi.projectWrite ? 'workspace-write' : 'read-only'),
          },
        });
      const name = join(home, 'run-' + randomUUID());
      const marker = name + '.json',
        policyFile = name + '.mjs',
        file = name + '.yml';
      const policy = permissions && dshPolicyPlugin(permissions, cwd, marker);
      if (policy) {
        await writeFile(policyFile, policy.source, { mode: 0o600, flag: 'wx' });
        entries.push({ insert: [{ id: 'echo-task-policy', name: policyFile }] });
      }
      if (entries.length) {
        await writeFile(file, serializeDshPatch(entries), { mode: 0o600, flag: 'wx' });
        args.push('--patch', file);
      }
      return {
        command: p.command,
        args,
        env,
        async ready() {
          if (!policy) return;
          let digest = '';
          for (let i = 0; i < 40 && !digest; i++) {
            try {
              digest = JSON.parse(await readFile(marker, 'utf8')).digest;
            } catch {
              await new Promise((r) => setTimeout(r, 50));
            }
          }
          invariant(digest === policy.digest, 'dsh_policy', '未确认工作目录与权限配置。');
        },
        async cleanup() {
          await Promise.allSettled(
            [marker, policyFile, file].map((path) => rm(path, { force: true })),
          );
        },
      };
    },
    modelId(value, p) {
      try {
        const tuple = JSON.parse(value);
        if (Array.isArray(tuple)) return tuple[0] === p.provider ? tuple[1] : '';
      } catch {}
      return value;
    },
  },access);
}
