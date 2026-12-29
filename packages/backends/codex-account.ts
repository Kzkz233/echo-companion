import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { invariant, type Profile } from '../contracts/index.ts';
import { StdioRpc } from './rpc.ts';
import { version } from '../contracts/version.ts';
import { resolveCodexCommand } from './codex-command.ts';

// Account RPC has a different lifetime from an ACP turn. Never accept work here.
export class CodexAccount {
  private clients = new Map<string, Promise<StdioRpc>>();
  private configurations = new Map<string, string>();
  private active = new Map<string, number>();
  private idle = new Map<string, NodeJS.Timeout>();
  private loginUntil = new Map<string, number>();
  private closing = false;
  constructor(readonly dataRoot:string, readonly idleMs=120000) {}
  private connectionKey(profile: Profile) {
    return profile.connectionId ?? profile.id;
  }
  async releaseConnection(id: string) {
    invariant(!this.active.has(id), 'backend_busy', '连接仍在使用中');
    clearTimeout(this.idle.get(id));
    this.idle.delete(id);
    this.loginUntil.delete(id);
    this.configurations.delete(id);
    const client = this.clients.get(id);
    this.clients.delete(id);
    if (client) await (await client).close();
  }
  private async use<T>(profile: Profile, operation: () => Promise<T>): Promise<T> {
    invariant(!this.closing, 'backend_closed', 'Codex 后端已关闭');
    clearTimeout(this.idle.get(this.connectionKey(profile)));
    this.idle.delete(this.connectionKey(profile));
    this.active.set(
      this.connectionKey(profile),
      (this.active.get(this.connectionKey(profile)) ?? 0) + 1,
    );
    try {
      return await operation();
    } finally {
      const remaining = (this.active.get(this.connectionKey(profile)) ?? 1) - 1;
      if (remaining) this.active.set(this.connectionKey(profile), remaining);
      else {
        this.active.delete(this.connectionKey(profile));
        const client = this.clients.get(this.connectionKey(profile));
        if (client && !this.closing)
          this.idle.set(
            this.connectionKey(profile),
            setTimeout(
              () => {
                this.idle.delete(this.connectionKey(profile));
                if (
                  this.active.has(this.connectionKey(profile)) ||
                  this.clients.get(this.connectionKey(profile)) !== client
                )
                  return;
                this.clients.delete(this.connectionKey(profile));
                this.configurations.delete(this.connectionKey(profile));
                this.loginUntil.delete(this.connectionKey(profile));
                void client.then((rpc) => rpc.close()).catch(() => {});
              },
              Math.max(
                this.idleMs,
                (this.loginUntil.get(this.connectionKey(profile)) ?? 0) - Date.now(),
              ),
            ).unref(),
          );
      }
    }
  }
  private async client(profile: Profile) {
    const configuration = JSON.stringify([profile.command, profile.args, profile.cwd]);
    const existing = this.clients.get(this.connectionKey(profile));
    if (existing) {
      const rpc = await existing;
      if (
        this.configurations.get(this.connectionKey(profile)) === configuration &&
        rpc.child.exitCode === null &&
        rpc.child.signalCode === null
      )
        return rpc;
      await rpc.close();
      this.clients.delete(this.connectionKey(profile));
    }
    this.configurations.set(this.connectionKey(profile), configuration);
    const opening = (async () => {
      const home = join(this.dataRoot, 'harnesses', 'codex', this.connectionKey(profile));
      mkdirSync(home, { recursive: true });
      const environment = { ...process.env };
      for (const key of Object.keys(environment))
        if (key.startsWith('CODEX_') || ['OPENAI_API_KEY', 'OPENAI_BASE_URL'].includes(key))
          delete environment[key];
      const launch = await resolveCodexCommand(profile.command, profile.args.length ? profile.args : ['app-server'], { env: environment });
      const rpc: StdioRpc = new StdioRpc(
        launch.command,
        launch.args,
        profile.cwd || home,
        {
          ...environment,
          CODEX_HOME: home,
          CODEX_SQLITE_HOME: home,
        },
        async () => { throw Error('Unsupported account request') },
      );
      try {
        await rpc.call('initialize', {
          clientInfo: { name: 'echo', title: 'Echo', version },
          capabilities: { experimentalApi: true },
        });
        rpc.notify('initialized');
        return rpc;
      } catch (e) {
        rpc.close();
        this.clients.delete(this.connectionKey(profile));
        throw e;
      }
    })();
    this.clients.set(this.connectionKey(profile), opening);
    return opening;
  }
  async authenticate(profile: Profile, action: 'status' | 'login' | 'cancel', loginId?: string) {
    return this.use(profile, () => this.authentication(profile, action, loginId));
  }
  private async authentication(
    profile: Profile,
    action: 'status' | 'login' | 'cancel',
    loginId?: string,
  ) {
    const rpc = await this.client(profile);
    if (action === 'status') {
      const status = await rpc.call('account/read', { refreshToken: false });
      if (status.account) this.loginUntil.delete(this.connectionKey(profile));
      return status;
    }
    if (action === 'cancel') {
      this.loginUntil.delete(this.connectionKey(profile));
      invariant(loginId, 'missing_login', '缺少登录编号');
      return await rpc.call('account/login/cancel', { loginId });
    }
    const result = await rpc.call('account/login/start', { type: 'chatgpt' });
    this.loginUntil.set(this.connectionKey(profile), Date.now() + 15 * 60000);
    return result;
  }
  async close() {
    this.closing = true;
    for (const timer of this.idle.values()) clearTimeout(timer);
    this.idle.clear();
    this.loginUntil.clear();
    for (const client of this.clients.values()) {
      try {
        await (await client).close();
      } catch {}
    }
    this.clients.clear();
  }
}
