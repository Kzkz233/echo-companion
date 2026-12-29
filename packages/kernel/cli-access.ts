import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { GenerateRequest } from '../contracts/index.ts';
import type { workBridge } from './work-bridge.ts';
import { invariant, type Profile } from '../contracts/index.ts';
import type { Registry } from './registry.ts';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const newKey = () => 'ec_' + randomBytes(32).toString('base64url');
const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{C}]+$/u);
const scopes = z.array(z.string().regex(/^[\w.-]{1,120}$/)).max(128);
const clientSchema = z.object({
  id: z.string(),
  name: z.string(),
  scopes,
  enabled: z.boolean(),
  verifier: z.string().optional(),
  created: z.string(),
});
type Client = z.infer<typeof clientSchema>;
type Bridge = NonNullable<ReturnType<typeof workBridge>>;
export type CliGrant = Pick<Client, 'id' | 'name' | 'scopes'> & { work?: Bridge['call']; runId?:string };
export type CliScope = { id: string; label: string; write?: boolean };
export type WorkerCli = (
  p: Profile,
  request?: GenerateRequest,
  identityKind?: string,
) => { taskTools?: Pick<Bridge, 'server' | 'allows'>; env: NodeJS.ProcessEnv; release: () => void };

// Application grants belong to this installation, not to a conversation or a backup.
// A worker receives an expiring handle to its grant, never a desktop or owner token.
export class CliAccess {
  private clients: Client[];
  private readonly file: string;
  private sessions = new Map<string, {id:string;runId?:string}>();
  private lastUse = new Map<string, { at: string; method: string }>();
  private url = '';
  private bridges = new Map<string, Bridge['call']>();
  constructor(
    root: string,
    private bridge?: (request: GenerateRequest, url: string, ticket: string) => Bridge | undefined,
  ) {
    this.file = join(root, 'credentials', 'cli-access.json');
    this.clients = existsSync(this.file)
      ? z.array(clientSchema).parse(JSON.parse(readFileSync(this.file, 'utf8')))
      : [];
  }
  private save(rows: Client[]) {
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = this.file + '.' + randomUUID() + '.tmp';
    writeFileSync(temp, JSON.stringify(rows), { mode: 0o600, flag: 'wx' });
    renameSync(temp, this.file);
    this.clients = rows;
  }
  listen(url: string) {
    this.url = url;
    if (!url) {
      this.sessions.clear();
      this.bridges.clear();
    }
  }
  private workerId(p:Profile,kind:string) {
    return 'worker-'+hash(JSON.stringify([kind,p.connectionId??p.id,p.command,p.args]));
  }
  localWorker(p:Profile,identityKind=p.kind) {
    return this.clients.find(c=>!c.verifier && c.id===this.workerId(p,identityKind))?.enabled;
  }
  worker: WorkerCli = (p, request, identityKind=p.kind) => {
    const id = this.workerId(p,identityKind);
    let client = this.clients.find((c) => c.id === id);
    if (!client) {
      const name = (p.kind === 'codex' ? 'Codex' : p.kind.toUpperCase()) + ' · ' + p.name;
      client = {
        id,
        name: name.replace(/\p{C}/gu, '').slice(0, 80),
        scopes: [],
        enabled: true,
        created: new Date().toISOString(),
      };
      this.save([...this.clients, client]);
    }
    const key = newKey();
    const ticket = newKey();
    const work = request && this.bridge?.(request, this.url, ticket);
    invariant(
      !work || (client.enabled && this.url),
      'cli_worker_disabled',
      '此工作端的应用访问已停用或服务未就绪。',
    );
    if (client.enabled && this.url) {
      const session={id,runId:request?.principal?.runId};
      if (work) {
        this.sessions.set(ticket, session);
        this.bridges.set(ticket, work.call);
      } else this.sessions.set(key, session);
    }
    return {
      taskTools: work && {
        server: work.server,
        allows: (tool) => this.bridges.get(ticket) === work.call && work.allows(tool),
      },
      env: { ECHO_CLI_KEY: key, ECHO_CLI_URL: this.url },
      release: () => {
        this.sessions.delete(key);
        this.sessions.delete(ticket);
        this.bridges.delete(ticket);
      },
    };
  };
  authenticate(key: string) {
    if (!/^ec_[a-zA-Z0-9_-]{43}$/.test(key)) return;
    const worker = this.sessions.get(key);
    const digest = hash(key);
    const row = this.clients.find((c) => c.enabled && (c.id === worker?.id || c.verifier === digest));
    if (row) return { id: row.id, name: row.name, scopes: row.scopes, work: this.bridges.get(key),runId:worker?.runId };
  }
  used(client: CliGrant, method: string) {
    this.lastUse.set(client.id, { at: new Date().toISOString(), method });
  }
  register(registry: Registry, catalog: () => Promise<CliScope[]>) {
    const register = (name: string, input: z.ZodType, run: (v: any) => unknown) =>
      registry.register({
        name: 'cliAccess.' + name,
        owner: 'core',
        description: '管理本机应用访问',
        agentTool: false,
        input,
        output: z.unknown(),
        permission: 'credentials.write',
        run: async (v, c) => {
          invariant(c.kind === 'ui', 'cli_access_ui', '仅可在 Echo 设置中管理应用访问。');
          return run(v);
        },
      });
    register('list', z.strictObject({}), async () => ({
      clients: this.clients.map(({ verifier, ...client }) => ({
        ...client,
        worker: !verifier,
        last: this.lastUse.get(client.id),
      })),
      scopes: await catalog(),
    }));
    register(
      'save',
      z.strictObject({ id: z.string().optional(), name: label, scopes, enabled: z.boolean() }),
      async (v) => {
        const available = await catalog();
        invariant(
          v.scopes.every((id: string) => available.some((s) => s.id === id)),
          'cli_scope',
          '可用权限已变化，请刷新。',
        );
        const previous = this.clients.find((c) => c.id === v.id);
        invariant(!v.id || previous, 'cli_missing', '应用已移除。');
        const key = previous ? undefined : newKey();
        const row = clientSchema.parse({
          ...(previous ?? { id: randomUUID(), created: new Date().toISOString(), verifier: hash(key!) }),
          name: v.name,
          scopes: [...new Set(v.scopes)],
          enabled: v.enabled,
        });
        this.save([...this.clients.filter((c) => c.id !== row.id), row]);
        if (!row.enabled) this.invalidate(row.id);
        return { id: row.id, key };
      },
    );
    register('revoke', z.strictObject({ id: z.string() }), ({ id }) => {
      const row = this.clients.find((c) => c.id === id);
      invariant(row, 'cli_missing', '应用已移除。');
      this.save(
        row.verifier
          ? this.clients.filter((c) => c.id !== id)
          : this.clients.map((c) => (c.id === id ? { ...c, enabled: false, scopes: [] } : c)),
      );
      this.invalidate(id);
      return { revoked: true };
    });
  }
  private invalidate(id: string) {
    for (const [key, owner] of this.sessions)
      if (owner.id === id) {
        this.sessions.delete(key);
        this.bridges.delete(key);
      }
    this.lastUse.delete(id);
  }
}
