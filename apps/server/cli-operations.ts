import { createHash } from 'node:crypto';
import { z } from 'zod';
import { cliCommands, cliScopes } from '../../packages/contracts/cli.ts';
import { id, invariant } from '../../packages/contracts/index.ts';
import { internal } from '../../packages/kernel/registry.ts';
import type { Application } from './application.ts';

function operation(app: Application, name: string) {
  const spec = Object.hasOwn(cliCommands, name) ? cliCommands[name] : undefined;
  if (!spec) return;
  const owner = ['work', 'automation', 'outputs'].includes(spec.operation.split('.')[0])
    ? 'core'
    : spec.operation.split('.')[0];
  const op = app.registry
    .list(internal)
    .find((o) => o.name === spec.operation && o.owner === owner && !o.roleOnly);
  return op && { spec, op };
}
export function commandList(app: Application) {
  return Object.keys(cliCommands).flatMap((name) => {
    const v = operation(app, name);
    if (!v) return [];
    let inputSchema: Record<string, unknown>;
    try {
      inputSchema = z.toJSONSchema(v.op.input, { io: 'input', unrepresentable: 'any' });
    } catch {
      inputSchema = { type: 'object' };
    }
    return [
      { ...v.spec, id: name, label: v.op.description, permission: v.op.permission, inputSchema },
    ];
  });
}
export async function accessCatalog(app: Application) {
  const active=new Set(commandList(app).map(c=>c.externalScope));
  return [
    ...cliScopes.filter(g=>active.has(g.id)).map(({commands,...row})=>row),
    ...(await app.cli.list()).filter(c=>c.externalRead).map(c=>({id:'plugin.'+c.id,label:c.label})),
  ];
}
export async function cliOperation(app: Application, raw: unknown, client?:import('../../packages/kernel/cli-access.ts').CliGrant) {
  const { name, input, confirm, dryRun, requestId } = z
    .strictObject({
      name: z.string(),
      input: z.record(z.string(), z.unknown()),
      confirm: z.boolean().optional(),
      dryRun: z.boolean().optional(),
      requestId: id.optional(),
    })
    .parse(raw);
  const row = operation(app, name);
  invariant(row, 'cli_unavailable', '未启用此命令。请检查相应插件。');
  const { spec, op } = row;
  invariant(!client || (spec.externalScope && client.scopes.includes(spec.externalScope)),
    'cli_scope','应用未获此命令的访问权限。请在「设置 → 高级设置 → 应用访问」中调整。');
  if (name === 'knowledge move')
    invariant(typeof input.folder === 'string', 'folder', '请指定目标目录。');
  if (op.name === 'semantic.status' || op.name === 'semantic.index') {
    if (input.vaultId !== undefined) {
      input.filter = { ...(input.filter as object), vaultId: input.vaultId };
      delete input.vaultId;
    }
    if (op.name === 'semantic.index')
      invariant((input.filter as any)?.vaultId, 'vault_required', '请指定知识库。');
  }
  if (name === 'memory read') {
    invariant(typeof input.personaId === 'string', 'persona_required', '请指定伙伴。');
  }
  if (spec.action) {
    input.action = spec.action;
    input.confirmed = true;
    if (!input.items) {
      input.items = [{ id: input.id, revision: input.revision }];
      delete input.id;
      delete input.revision;
    }
  }
  if (spec.write) {
    invariant(requestId, 'request_id', '写操作需要请求编号。');
    if (
      [
        'knowledge.import-job',
        'knowledge.reparse',
        'semantic.migration.start',
        'semantic.index',
        'outputs.notify',
      ].includes(op.name)
    )
      input.requestId = requestId;
  }
  try {
    op.input.parse(input);
  } catch (e) {
    const fields =
      e instanceof z.ZodError ? e.issues.map((i) => i.path.join('.')).join(', ') : 'input';
    throw Error('参数无效：' + fields + '。使用 commands --json 查看参数结构。');
  }
  if (dryRun)
    return {
      name,
      valid: true,
      write: !!spec.write,
      requiresConfirmation: !!spec.confirm,
      requestId,
    };
  invariant(!spec.confirm || confirm, 'confirmation', '请先核对参数，再添加 --confirm。');
  const call = () =>
    app.registry.call(op.name, input, {
      kind: 'cli',
      permissions: new Set([op.permission]),
      ...(op.owner === 'memory' ? { personaId: id.parse(input.personaId) } : {}),
    });
  if (!spec.write) return call();
  const key = client ? 'cli.client.'+client.id+'.'+requestId : 'cli.operation.' + requestId;
  const hash = createHash('sha256')
    .update(JSON.stringify([name, input]))
    .digest('hex');
  const prior = app.store.receipt(key);
  if (prior) {
    invariant(prior.hash === hash, 'idempotency_conflict', '请求编号已用于不同的操作或输入。');
    invariant(
      prior.state === 'completed',
      'unknown',
      '该请求此前已提交，执行结果尚未确认，请先核对，避免重复执行。',
    );
    return prior.result;
  }
  app.store.saveReceipt(key,{state:'accepted',hash,processId:process.pid,scope:spec.externalScope});
  const run = async () => {
    const result = await call();
    const response = {
      ...(result && typeof result === 'object' && !Array.isArray(result) ? result : { result }),
      requestId,
    };
    app.store.saveReceipt(key, { state: 'completed', hash, result: response,scope:spec.externalScope });
    return response;
  };
  const pending = run().catch((e) => {
    app.store.saveReceipt(key, { state: 'unknown', hash, scope:spec.externalScope,code: e?.code ?? 'operation_failed' });
    throw e;
  });
  if (op.name === 'backup.run') {
    void pending.catch(() => {});
    return { state: 'accepted', requestId };
  }
  return pending;
}
