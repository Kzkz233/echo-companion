import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Application } from './application.ts';
import { modelUsage } from './model-usage.ts';
import { removeWorkerChoice } from '../../plugins/delegation/profile-links.ts';
import { id, invariant, profileSchema } from '../../packages/contracts/index.ts';
import { modelProfileSchema, type Connection } from '../../packages/contracts/inference.ts';
import { modelFieldsForTask, configuredTaskModel } from '../../packages/contracts/task-model.ts';
import { characterSettings } from '../../packages/kernel/characters.ts';
import { chatSetup } from '../../packages/contracts/chat-setup.ts';
import { service } from './chat-setup.ts';
import { ApiBackend } from '../../packages/backends/api.ts';
import type { Caller } from '../../packages/kernel/registry.ts';

const attach = z.object({
  catalogOwner: modelProfileSchema.shape.catalogOwner,
  requestId: z.string().uuid(),
  purpose: z.enum(['generation', 'embedding', 'reranking', 'transcription']),
  model: z.string().trim().min(1).max(4096),
  name: z.string().trim().max(100).optional(),
  vision: z.boolean().default(false),
  inputs: modelProfileSchema.shape.embedding.unwrap().shape.inputs.optional(),
  dimensions: z.number().int().positive().max(65536).optional(),
  options: modelProfileSchema.shape.options.optional(),
  reasoningStyle: modelProfileSchema.shape.reasoningStyle.optional(),
  probe: z.enum(['text', 'image', 'chat']).optional(),
  source: z.discriminatedUnion('type', [
    z.object({ type: z.literal('reuse'), id }),
    z.object({ type: z.literal('api'), setup: chatSetup }),
    z.object({ type: z.literal('adapter'), id, config: z.record(z.string(), z.unknown()) }),
  ]),
});
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const keyInput = z.object({
  id,
  revision: z.string().length(64),
  secret: z.string().trim().min(1).max(8192),
});
type Defaults = Record<string, { main: string; routes: Record<string, string> }>;

export function registerModelResources(app: Application, defaults: () => Defaults) {
  const catalog = app.router.inference;
  const register = <T extends z.ZodType>(
    name: string,
    description: string,
    input: T,
    permission: string,
    run: (v: z.output<T>, caller: Caller, signal: AbortSignal) => unknown,
  ) =>
    app.registry.register({
      name,
      description,
      input,
      permission,
      output: z.unknown(),
      agentTool: false,
      owner: 'core',
      run,
    });

  async function uses(ids: string[], caller: Caller, signal: AbortSignal) {
    const tasks = app.registry.allowed(caller, 'automation.read') ? await app.automation.catalog(signal) : undefined;
    const {references} = modelUsage(app,ids);
    if (!tasks) return references;
    const roles = defaults();
    for (const type of tasks.types)
      for (const item of type.items) {
        const settings = item.settings ?? {};
        const owner = item.personaId ?? String(settings.personaId ?? '');
        const role = roles[owner];
        if (!role) continue;
        const fields = modelFieldsForTask(type.fields, settings);
        const policy = fields.some((f) => f.kind === 'execution')
          ? characterSettings(app.store, owner, 'delegation', {})
          : undefined;
        const selected = new Set(
          fields.map(
            (f) => configuredTaskModel(f, settings, role.main, role.routes, policy).profileId,
          ),
        );
        const name = app.store.document<{ name: string }>('personas', owner)?.name;
        for (const modelId of selected)
          if (modelId)
            references.get(modelId)?.push({
              kind: 'task',
              id: type.id + ':' + item.id,
              label: [name, item.name].filter(Boolean).join(' · '),
            });
      }
    return references;
  }
  register(
    'inference.references',
    '读取模型的配置引用',
    z.object({ id }),
    'system.read',
    async (v, c, s) => (await uses([v.id], c, s)).get(v.id),
  );
  register('profiles.delete','删除模型配置',z.object({id,removeFrom:z.array(id).default([])}),'system.write',async (v,caller,signal)=>{
    const refs=(await uses([v.id],caller,signal)).get(v.id)??[];
    signal.throwIfAborted();
    const changed:string[]=[];
    app.store.transaction(()=>{
      const {references,history}=modelUsage(app,[v.id]);
      const current=references.get(v.id)??[];
      invariant(!app.store.unresolved().some(r=>r.profileId===v.id),'backend_busy','模型仍有未核对的运行');
      invariant([...refs,...current].every(ref=>ref.kind==='candidate'),'model_referenced',
        '此模型仍被伙伴或任务使用，请先更换这些配置中的模型。');
      const owners=current.map(ref=>ref.id).sort();
      const confirmed=[...v.removeFrom].sort();
      invariant(owners.length===confirmed.length && owners.every((owner,i)=>owner===confirmed[i]),
        'model_candidates_changed','请核对使用此模型的伙伴，确认后再从候选列表中移除。');
      for (const owner of owners) {
        removeWorkerChoice(app.store,owner,v.id);
        changed.push(owner);
      }
      for(const conversationId of history.get(v.id)??[]) app.store.releaseBinding(conversationId,v.id);
      app.store.remove('profiles',v.id);
      app.store.remove('model-generation-tests',v.id);
    });
    for(const personaId of changed)app.events.emit('characters.changed',{personaId});
    app.events.emit('models.changed',{});
    return {deleted:true};
  });
  function version(connection: Connection) {
    const models = catalog.models().filter((m) => m.connectionId === connection.id);
    const key = String(connection.config.apiKeyRef ?? '');
    return digest([connection, models, key && app.secrets.identity(key)]);
  }
  register(
    'inference.usage',
    '读取模型引用与本机凭据状态',
    z.object({}),
    'system.read',
    async (_, caller, signal) => {
      const models = catalog.models();
      const refs = await uses(
        models.map((m) => m.id),
        caller,
        signal,
      );
      const connections = catalog.connections().map((c) => {
        const key = String(c.config.apiKeyRef ?? '');
        const adapter = catalog.adapters().find((a) => a.id === c.adapterId);
        const editable =
          adapter?.family === 'api' && adapter.connectionFields.some((f) => f.key === 'apiKeyRef');
        const managed = key.startsWith('env:');
        return {
          id: c.id,
          configured: !!key && !!app.secrets.identity(key),
          managed,
          revision: editable && !managed ? version(c) : undefined,
        };
      });
      const disk = await app.localResources.inventory(
        models,
        new Map(catalog.connections().map((c) => [c.id, c.adapterId])),
      );
      return { models: Object.fromEntries(refs), connections, disk };
    },
  );

  const changing = new Set<string>();
  register(
    'connections.rotateKey',
    '更新指定连接的共享凭据',
    keyInput,
    'credentials.write',
    async (v, c, signal) => {
      invariant(
        app.registry.allowed(c, 'system.write') && (c.kind === 'ui' || c.kind === 'internal'),
        'permission_denied',
        '请在设置中更新凭据。',
      );
      const connection = catalog.connections().find((x) => x.id === v.id);
      invariant(
        connection &&
          catalog.adapter(connection.adapterId).family === 'api' &&
          !String(connection.config.apiKeyRef ?? '').startsWith('env:'),
        'connection_missing',
        '请确认连接的凭据由 Echo 保存。',
      );
      invariant(
        !changing.has(v.id) && version(connection) === v.revision,
        'revision_conflict',
        '连接或引用已变化，请刷新后重新确认。',
      );
      changing.add(v.id);
      // A failed change must leave both the old credential and its other consumers intact.
      const ref = 'connection-' + randomUUID();
      try {
        await app.secrets.set(ref, v.secret);
        signal.throwIfAborted();
        const current = catalog.connections().find((x) => x.id === v.id);
        invariant(
          current && version(current) === v.revision,
          'revision_conflict',
          '连接或引用已变化，请刷新后重新确认。',
        );
        await catalog.saveConnection({ ...current, config: { ...current.config, apiKeyRef: ref } });
      } catch (e) {
        await app.secrets.remove(ref);
        throw e;
      } finally {
        changing.delete(v.id);
      }
      app.events.emit('connections.changed', {});
      return { saved: true };
    },
  );

  // Registration is independent from assignment. Only the caller's draft receives the new ID.
  register(
    'models.connect',
    '为当前用途连接模型',
    attach,
    'system.write',
    async (v, caller, signal) => {
      invariant(
        caller.kind === 'ui' || caller.kind === 'internal',
        'permission_denied',
        '请在功能设置中连接模型。',
      );
      const key = 'attach-' + v.requestId;
      invariant(!changing.has(key), 'setup_busy', '正在保存连接。');
      changing.add(key);
      const connectionId = 'service-' + v.requestId,
        modelId = 'model-' + v.requestId;
      let created = false,
        reference = '';
      try {
        await catalog.refresh();
        const { source, purpose } = v;
        const target = source.type === 'api' ? service(source.setup) : undefined;
        const adapterId =
          source.type === 'reuse'
            ? catalog.connections().find((row) => row.id === source.id)?.adapterId
            : source.type === 'adapter'
              ? source.id
              : 'core.api';
        invariant(adapterId, 'missing_connection', '所选连接已不可用。');
        const adapter = catalog.adapter(adapterId);
        invariant(
          !adapter.workerOnly && adapter[purpose]?.length,
          'unsupported',
          '当前用途不支持该连接。',
        );
        const secret = source.type === 'api' ? source.setup.secret : '';
        if (secret)
          invariant(
            app.registry.allowed(caller, 'credentials.write'),
            'permission_denied',
            '没有保存凭据的权限。',
          );
        const existing =
          source.type === 'reuse'
            ? catalog.connections().find((c) => c.id === source.id)
            : undefined;
        const identity = existing?.id ?? connectionId;
        const inputs =
          purpose === 'transcription'
            ? ['audio']
            : purpose === 'generation' && v.vision
              ? ['text', 'image']
              : (v.inputs ?? ['text']);
        const model = modelProfileSchema.parse({
          id: modelId,
          catalogOwner: v.catalogOwner,
          connectionId: identity,
          model: v.model,
          name: v.name || v.model.split(/[\\/]/).pop()?.slice(0, 100) || adapter.label,
          generation: {
            enabled: purpose === 'generation',
            inputs: purpose === 'generation' ? inputs : ['text'],
          },
          embedding: {
            enabled: purpose === 'embedding',
            inputs: purpose === 'embedding' ? inputs : ['text'],
            dimensions: v.dimensions,
          },
          ...(['reranking', 'transcription'].includes(purpose)
            ? { [purpose]: { enabled: true, inputs } }
            : {}),
          options: v.options,
          reasoningStyle: v.reasoningStyle,
        });
        const duplicate = catalog.models().find((m) => m.id === modelId);
        if (duplicate) {
          invariant(
            duplicate.model === model.model &&
              duplicate.connectionId === identity &&
              duplicate[purpose]?.enabled,
            'setup_conflict',
            '该请求已用于其他模型，请重新添加。',
          );
          return { id: modelId };
        }
        if (!existing)
          invariant(
            !catalog.connections().some((c) => c.id === connectionId),
            'setup_conflict',
            '请重新添加连接。',
          );
        if (v.probe) {
          invariant(
            adapter.family === 'api' && purpose === 'generation',
            'probe_unsupported',
            '此连接不支持对话测试。',
          );
          const profile = profileSchema.parse({
            ...existing?.config,
            ...target,
            ...model,
            kind: adapter.engine,
            vision: v.vision,
          });
          const api = existing
            ? app.api
            : new ApiBackend(async () => secret, app.modelNetwork.fetch);
          const check = await api.checkGeneration(profile, signal, v.probe);
          invariant(
            check.ok && (v.probe !== 'chat' || check.continued),
            'test_failed',
            check.image?.error || check.error || '未通过伙伴工具调用测试。',
          );
        }
        signal.throwIfAborted();
        if (existing) {
          invariant(
            digest(existing) === digest(catalog.connections().find((c) => c.id === identity)),
            'revision_conflict',
            '所选连接已变化，请重新选择。',
          );
        } else {
          if (secret) {
            reference = 'connection-' + randomUUID();
            await app.secrets.set(reference, secret);
          }
          const config =
            source.type === 'adapter'
              ? source.config
              : {
                  endpoint: target!.endpoint,
                  protocol: target!.protocol,
                  ...(reference ? { apiKeyRef: reference } : {}),
                };
          invariant(
            source.type !== 'adapter' || (adapter.family === 'local-runtime' && !config.apiKeyRef),
            'unsupported',
            '请选择本地模型接入器。',
          );
          await catalog.saveConnection({
            id: identity,
            name: target?.name ?? adapter.label,
            adapterId,
            deployment: !target || target.local ? 'local' : 'cloud',
            config,
            purposes: [purpose],
          });
          created = true;
        }
        await catalog.saveModel(model);
        app.events.emit(created ? 'connections.changed' : 'models.changed', {});
        return { id: modelId };
      } catch (error) {
        if (created && !catalog.models().some((m) => m.connectionId === connectionId))
          app.store.remove('connections', connectionId);
        if (reference && !catalog.connections().some((c) => c.config.apiKeyRef === reference))
          await app.secrets.remove(reference);
        throw error;
      } finally {
        changing.delete(key);
      }
    },
  );
}
