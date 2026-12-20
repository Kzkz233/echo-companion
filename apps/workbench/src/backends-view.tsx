import { AppTime } from './message-time.tsx';
import { QuickModel } from './quick-model.tsx';
import { CredentialInput } from './credential-input.tsx';
import { openCodexLogin } from './account-login.ts';
import {
  connectionForPurpose,
  isBundledEmbedding,
  modelDisplayName,
} from '../../../packages/contracts/model-services.ts';
import { useEffect } from 'react';
import { useRef, useState } from 'react';
import { z } from 'zod';
import { rpc } from './client.ts';
import { t } from './i18n.ts';
import { ReasoningSelect } from './reasoning-select.tsx';
import type { ModelListing } from '../../../packages/contracts/reasoning.ts';
import {
  Button,
  PathInput,
  requestNavigation,
  sameData,
  useUnsavedChanges,
  useConfirm,
} from './ui.tsx';
import {
  connectionSchema,
  modelProfileSchema,
  type AdapterDescriptor,
  type ModelProfile,
  type Connection,
} from '../../../packages/contracts/inference.ts';
type GenerationCheck = {
  at: string; model: string; protocol: string; toolCall: boolean; continued: boolean;
  textReceived: boolean; note?: string; error?: string;
  reasoningRequest?: { sent: boolean; fields: string[]; accepted: boolean };
  image?: { ok: boolean; error?: string };
};
function ModelGenerationCheck({ model, connection, changed }: {
  model: ModelProfile; connection: Connection; changed: boolean;
}) {
  const [last, setLast] = useState<{ current: boolean; result: GenerationCheck } | null>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const revision = JSON.stringify([model, connection]);
  const serial = useRef(0);
  useEffect(() => {
    const ticket = ++serial.current;
    setLast(null); setBusy(false); setIssue('');
    if (!changed) void rpc<typeof last>('profiles.lastGenerationTest', { id: model.id })
      .then(saved => { if (ticket === serial.current) setLast(saved); })
      .catch(error => { if (ticket === serial.current) setIssue(error.message); });
    return () => { serial.current++; };
  }, [revision, changed]);
  const test = async () => {
    const ticket = ++serial.current;
    setBusy(true); setIssue('');
    try {
      const result = await rpc<GenerationCheck>('profiles.testGeneration', { id: model.id });
      if (ticket === serial.current) setLast({ current: true, result });
    } catch (error) {
      if (ticket === serial.current) setIssue((error as Error).message);
    } finally {
      if (ticket === serial.current) setBusy(false);
    }
  };
  return <div className="model-probe">
    <div className="row wrap"><Button secondary disabled={changed || busy} onClick={() => void test()}>
      {t(busy ? '正在测试伙伴对话…' : '测试伙伴对话')}</Button>
      <small>{t(changed ? '保存模型后可测试当前配置。' : '使用测试对话，最多两次模型请求。支持图片的配置另测一张合成图，按服务计费。')}</small>
    </div>
    {issue && <small role="alert">{issue}</small>}
    {!changed && last && <div role="status">
      <small>{t(last.current ? '上次测试' : '以前配置的测试')} · <AppTime at={last.result.at} detail /> · {last.result.model} · {last.result.protocol}</small>
      <p>{[t(last.result.textReceived ? '已收到正文' : '未收到正文'),
        t(last.result.toolCall ? '已调用测试工具' : '本次未验证工具调用'),
        last.result.toolCall && t(last.result.continued ? '工具返回后已继续回答' : '工具返回后未完成回复')].filter(Boolean).join(' · ')}</p>
      {last.result.reasoningRequest && <p>{t('思考参数')} · {last.result.reasoningRequest.fields.length
        ? <>{last.result.reasoningRequest.fields.join(', ')} · {t(last.result.reasoningRequest.accepted ? '带参数请求成功' : '未验证成功')}</>
        : t(last.result.reasoningRequest.sent ? '本次请求未携带思考参数' : '未发送请求')}</p>}
      {!last.result.reasoningRequest && <small>{t('旧测试未记录思考参数')}</small>}
      {last.result.image ? <p className={last.result.image.ok ? '' : 'warning'}>{t('图像输入')} · {last.result.image.ok
        ? t('测试图识别正确') : t(last.result.image.error || '图像测试失败')}</p>
        : model.generation.inputs.includes('image') && <p>{t('图像输入')} · {t('未验证')}</p>}
      {last.result.note && <small>{t(last.result.note)}</small>}
      {last.result.error && <small className="warning">{t(last.result.error)}</small>}
    </div>}
  </div>;
}
const modalities = { text: '文本', image: '图像', audio: '音频', video: '视频' };
const defaults = (schema: any) => {
  try {
    return z.fromJSONSchema(schema).parse({}) as any;
  } catch {
    return {};
  }
};
function Fields({ fields, value, onChange }: any) {
  return fields.map((f: any) => (
    <label className="field" key={f.key}>
      <span>{t(f.label)}</span>
      {f.type === 'boolean' ? (
        <input
          type="checkbox"
          checked={value[f.key] ?? false}
          onChange={(e) => onChange(f.key, e.target.checked)}
        />
      ) : f.type === 'path' ? (
        <PathInput
          label={t(f.label)}
          directory={f.pathMode === 'directory'}
          value={value[f.key] ?? ''}
          onChange={(v: string) => onChange(f.key, v)}
        />
      ) : ['textarea', 'string-list'].includes(f.type) ? (
        <textarea
          aria-label={t(f.label)}
          rows={3}
          value={Array.isArray(value[f.key]) ? value[f.key].join('\n') : (value[f.key] ?? '')}
          onChange={(e) =>
            onChange(f.key, f.type === 'string-list' ? e.target.value.split('\n') : e.target.value)
          }
        />
      ) : f.type === 'select' ? (
        <select
          aria-label={t(f.label)}
          value={value[f.key] ?? ''}
          onChange={(e) => onChange(f.key, e.target.value)}
        >
          {f.options.map((o: string) => (
            <option key={o} value={o}>
              {t(f.optionLabels?.[o] ?? o)}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={f.type === 'number' ? 'number' : 'text'}
          value={value[f.key] ?? ''}
          onChange={(e) =>
            onChange(f.key, f.type === 'number' ? Number(e.target.value) : e.target.value)
          }
        />
      )}
    </label>
  ));
}
function BackendServices({
  data,
  act,
  owner = 'core',
  purpose = 'generation',
  embedded = false, initialConnectionId, initialModelId, newService = false, addModel = false,
}: any) {
  const allAdapters = data.inference.adapters;
  const accepts = (adapter: any) =>
    purpose === 'transcription'
      ? !!adapter.transcription?.length
      : purpose === 'embedding'
        ? adapter.embedding.length > 0
        : purpose === 'reranking'
          ? !!adapter.reranking?.length
          : owner === 'core'
            ? !!adapter.generation.length && !adapter.workerOnly
            : adapter.owner === owner;
  const selectedAdapters = allAdapters.filter(accepts);
  const targetConnection = initialConnectionId ?? data.inference.models.find((m: ModelProfile) => m.id === initialModelId)?.connectionId;
  const initial = data.connections.find((c: Connection) => c.id === targetConnection);
  const groupId = initial && (initial.serviceId ?? initial.id);
  const visibleConnections = data.connections.filter((connection: any) => {
    const adapter = selectedAdapters.find((adapter: any) => adapter.id === connection.adapterId);
    return (!groupId || (connection.serviceId ?? connection.id) === groupId) && adapter && (connection.id === initialConnectionId || connectionForPurpose(connection, adapter, data.inference.models, purpose));
  });
  const visibleModels = data.inference.models.filter(
    (model: ModelProfile) =>
      visibleConnections.some((connection: Connection) => connection.id === model.connectionId) &&
      (purpose === 'embedding'
        ? model.embedding.enabled
        : purpose === 'transcription'
          ? model.transcription?.enabled
          : purpose === 'reranking'
            ? model.reranking?.enabled
            : owner === 'core'
              ? model.generation.enabled
              : true),
  );
  const adapters: AdapterDescriptor[] = selectedAdapters,
    models: ModelProfile[] = visibleModels,
    connections: Connection[] = visibleConnections;
  const createConnection = (mode = 'api') => {
    const a =
      (owner !== 'core' && purpose === 'generation' ? adapters[0] : undefined) ??
      (mode === 'local' ? adapters.find((a) => a.family === 'local-runtime') : undefined) ??
      adapters.find((a) => a.id === 'core.api') ??
      adapters[0];
    if (!a)
      return connectionSchema.parse({
        id: crypto.randomUUID(),
        name: t('新的服务'),
        adapterId: 'unavailable',
      });
    return connectionSchema.parse({
      id: crypto.randomUUID(),
      name: t('新的服务'),
      adapterId: a.id,
      purposes: [purpose],
      deployment: a.workerOnly
        ? 'harness'
        : a.family === 'local-runtime' || mode === 'local'
          ? 'local'
          : 'cloud',
      config: {
        ...defaults(a.connectionSchema),
        ...(mode === 'local' ? { endpoint: 'http://127.0.0.1:11434/v1' } : {}),
      },
    });
  };
  const createModel = (selected?: Connection) => {
    const c = selected ?? connections[0],
      a = adapters.find((a) => a.id === c?.adapterId);
    return modelProfileSchema.parse({
      id: crypto.randomUUID(),
      name: t('新的模型'),
      connectionId: c?.id ?? 'unselected',
      ...(a?.engine==='acp' ? {model:'default'} : {}),
      generation: {
        enabled: purpose === 'generation' && (a ? !!a.generation.length : true),
        inputs: ['text'],
      },
      embedding: {
        enabled: purpose === 'embedding',
        inputs: ['text'],
      },
      ...(purpose === 'reranking' ? { reranking: { enabled: true, inputs: ['text'] } } : {}),
      ...(purpose === 'transcription'
        ? { transcription: { enabled: true, inputs: ['audio'] } }
        : {}),
      options: a ? defaults(a.modelSchema) : {},
    });
  };
  const [firstConnection] = useState<Connection>(() => newService ? createConnection() : initial ?? connections[0] ?? createConnection());
  const firstModel = models.find(m => m.id === initialModelId) ?? models.find(m => m.connectionId === firstConnection.id);
  const [tab, setTab] = useState(addModel || initialModelId && firstModel ? 'models' : 'connections'),
    [references, setReferences] = useState<{ id: string; kind: string; label: string }[]>([]),
    [connection, setConnection] = useState<Connection>(firstConnection),
    [model, setModel] = useState<ModelProfile>(() => addModel ? createModel(firstConnection) : firstModel ?? createModel(firstConnection)),
    [template, setTemplate] = useState(''),
    [secret, setSecret] = useState(''),
    [auth, setAuth] = useState<any>(),
    [connectionCheck, setConnectionCheck] = useState<any>(),
    [catalog, setCatalog] = useState<Record<string, ModelListing[]>>({}),
    [catalogIssue, setCatalogIssue] = useState(''),
    [catalogLoading, setCatalogLoading] = useState(false),
    [modelFeedback, setModelFeedback] = useState<{ message: string; failed: boolean }>(),
    [runtime, setRuntime] = useState<any>();
  useEffect(() => {
    if (!auth?.loginId || auth.account) return;
    let alive = true;
    let checking = false;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > 15 * 60000) {
        clearInterval(timer);
        if (alive) setAuth((value: any) => ({ ...value, loginId: undefined, authUrl: undefined }));
        return;
      }
      if (checking) return;
      checking = true;
      void rpc('connections.authenticate', { id: connection.id, action: 'status' })
        .then((status) => {
          if (alive && status.account) setAuth(status);
        })
        .catch(() => {})
        .finally(() => {
          checking = false;
        });
    }, 2500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [connection.id, auth?.loginId, Boolean(auth?.account)]);
  const connectionBase = useRef(connection),
    modelBase = useRef(model),
    confirm = useConfirm();
  const connectionChanged =
    Boolean(secret) ||
    !sameData(connection, connectionBase.current);
  const modelChanged = !sameData(model, modelBase.current);
  useUnsavedChanges(
    tab === 'models' ? modelChanged : connectionChanged,
    '模型服务',
  );
  const pickConnection = (v: Connection) =>
    requestNavigation(() => {
      connectionBase.current = v;
      setConnection(v);
      setSecret('');
      setAuth(undefined);
      setConnectionCheck(undefined);
      setModelFeedback(undefined);
      setTab('connections');
    });
  const pickModel = (v: ModelProfile) =>
    requestNavigation(() => {
      setTemplate('');
      setSecret('');
      setModelFeedback(undefined);
      modelBase.current = v;
      setModel(v);
      const parent = connections.find((connection) => connection.id === v.connectionId);
      if (parent) {
        setConnection(parent);
        connectionBase.current = parent;
      }
      setTab('models');
    });
  const adapter = adapters.find((a) => a.id === connection.adapterId),
    modelConnection = connections.find((c) => c.id === model.connectionId),
    modelAdapter = adapters.find((a) => a.id === modelConnection?.adapterId);
  const catalogRequest = useRef(0);
  useEffect(() => {
    let active = true;
    setReferences([]);
    if (tab === 'models' && data.inference.models.some((entry: any) => entry.id === model.id))
      void rpc('inference.references', { id: model.id })
        .then((rows) => {
          if (active) setReferences(rows);
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [tab, model.id]);
  const loadModels = async (id: string, refresh = false) => {
    const ticket = ++catalogRequest.current;
    setCatalogIssue('');
    setCatalogLoading(true);
    try {
      const models = await rpc<ModelListing[]>('connections.models', { id, refresh });
      if (ticket === catalogRequest.current) setCatalog((all) => ({ ...all, [id]: models }));
    } catch (error) {
      if (ticket === catalogRequest.current) setCatalogIssue((error as Error).message);
    } finally {
      if (ticket === catalogRequest.current) setCatalogLoading(false);
    }
  };
  useEffect(() => {
    if (
      tab === 'models' &&
      modelConnection &&
      modelAdapter?.modelCatalogProvider &&
      !catalog[modelConnection.id]
    )
      void loadModels(modelConnection.id);
    else {
      catalogRequest.current++;
      setCatalogIssue('');
      setCatalogLoading(false);
    }
    return () => {
      catalogRequest.current++;
    };
  }, [tab, modelConnection?.id, modelConnection?.adapterId]);
  const catalogOptions = catalog[model.connectionId] ?? [];
  const mode =
    adapter?.family === 'local-runtime' || connection.deployment === 'local'
      ? 'local'
      : adapter?.family === 'harness'
        ? 'harness'
        : 'api';

  const setCapability = (key: 'generation' | 'embedding', patch: any) =>
    setModel({ ...model, [key]: { ...model[key], ...patch } });
  const inputs = (key: 'generation' | 'embedding', supported: string[]) => (
    <div className="model-modalities">
      {Object.entries(modalities).map(([id, label]) => (
        <label className="inline-toggle" key={id}>
          <input
            type="checkbox"
            aria-label={t(key === 'generation' ? '生成输入' : '向量输入') + ' · ' + t(label)}
            checked={model[key].inputs.includes(id as any)}
            disabled={!supported.includes(id) || id === 'text'}
            onChange={(e) =>
              setCapability(key, {
                inputs: e.target.checked
                  ? [...model[key].inputs, id]
                  : model[key].inputs.filter((i) => i !== id),
              })
            }
          />
          {t(label)}
        </label>
      ))}
    </div>
  );
  return (
    <>
      {!embedded && (
        <div className="page-title">
          <h1>{t('模型服务')}</h1>
        </div>
      )}
      {!adapters.length ? (
        <p className="muted">{t('启用对应插件后即可配置服务。')}</p>
      ) : (
        <div className="inference-workspace service-workspace">
          <aside className="card inference-list">
            <div className="row between">
              <h2>
                {t(
                  purpose === 'embedding'
                    ? '语义索引模型'
                    : purpose === 'transcription'
                      ? '语音识别模型'
                      : purpose === 'reranking'
                        ? '重排模型'
                        : owner === 'core'
                          ? '模型服务'
                          : '执行配置',
                )}
              </h2>
              {!groupId && <Button secondary onClick={() => pickConnection(createConnection())}>
                {t('添加服务')}
              </Button>}
            </div>
            {connections.map((entry) => (
              <div
                className={'service-card ' + (entry.id === connection.id ? 'selected' : '')}
                key={entry.id}
              >
                <button className="service-card-heading" onClick={() => pickConnection(entry)}>
                  <strong>{entry.name}</strong>
                  <small>
                    {t(
                      entry.deployment === 'local'
                        ? '本地'
                        : entry.deployment === 'harness'
                          ? '外部执行器'
                          : '在线 API',
                    )}
                  </small>
                </button>
                {entry.id === connection.id && (
                  <div className="service-model-list">
                    {models
                      .filter((model) => model.connectionId === entry.id)
                      .map((item) => (
                        <button
                          key={item.id}
                          className={tab === 'models' && model.id === item.id ? 'selected' : ''}
                          onClick={() => pickModel(item)}
                        >
                          {modelDisplayName(item)}
                        </button>
                      ))}
                    <button className="text-button" onClick={() => pickModel(createModel(entry))}>
                      {t('添加模型')}
                    </button>
                  </div>
                )}
              </div>
            ))}
            {!connections.length && <p className="muted">{t('添加服务后选择要使用的模型。')}</p>}
          </aside>
          <div className="service-editor">
            {tab === 'connections' && (
              <section className="card inference-editor">
                <h2>{t('服务设置')}</h2>
                <label className="field">
                  <span>{t('服务名称')}</span>
                  <input
                    value={connection.name}
                    onChange={(e) => setConnection({ ...connection, name: e.target.value })}
                  />
                </label>
                {!adapter?.workerOnly && adapter?.family !== 'local-runtime' && (
                  <label className="field">
                    <span>{t('服务位置')}</span>
                    <select
                      aria-label={t('服务位置')}
                      value={connection.deployment === 'local' ? 'local' : 'cloud'}
                      onChange={(event) =>
                        setConnection({ ...connection, deployment: event.target.value as any })
                      }
                    >
                      <option value="cloud">{t('在线 API')}</option>
                      <option value="local">{t('本地')}</option>
                    </select>
                  </label>
                )}
                {adapters.filter(entry => entry.id !== 'core.pi').length > 1 &&
                  !models.some((item) => item.connectionId === connection.id) && (
                    <label className="field">
                      <span>{t('服务类型')}</span>
                      <select
                        aria-label={t('服务类型')}
                        value={connection.adapterId}
                        onChange={(event) => {
                          const next = adapters.find((entry) => entry.id === event.target.value)!;
                          setConnection({
                            ...connection,
                            adapterId: next.id,
                            deployment:
                              next.family === 'local-runtime' ? 'local' : connection.deployment,
                            config: defaults(next.connectionSchema),
                          });
                        }}
                      >
                        {adapters
                          .filter(
                            (entry) => entry.id !== 'core.pi' || connection.adapterId === entry.id,
                          )
                          .map((entry) => (
                            <option value={entry.id} key={entry.id}>
                              {t(entry.label)}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                {mode === 'local' && (
                  <p className="muted">
                    {t('连接已有本地 API 服务，或由 Echo 按需加载支持的模型。')}
                  </p>
                )}
                {adapter && (
                  <>
                    <Fields
                      fields={adapter.connectionFields.filter(
                        (f) =>
                          f.key !== 'apiKeyRef' &&
                          (f.key !== 'protocol' || purpose === 'generation') &&
                          (adapter.workerOnly || f.key !== 'provider') &&
                          (mode !== 'harness' || !['command', 'args', 'cwd'].includes(f.key)),
                      )}
                      value={{ ...defaults(adapter.connectionSchema), ...connection.config }}
                      onChange={(key: string, v: any) =>
                        setConnection({ ...connection, config: { ...connection.config, [key]: v } })
                      }
                    />
                    {adapter.engine === 'dsh' && (
                      <p className="muted">
                        {t(
                          'DSH 的 DeepSeek 官方连接使用 Messages API。官方域名填写 /v1 时，Echo 会自动改用 /anthropic。',
                        )}
                      </p>
                    )}
                    {mode === 'harness' &&
                      adapter.connectionFields.some((f) => f.key === 'command') && (
                        <details className="advanced-settings" open={adapter.engine==='acp' || undefined}>
                          <summary>{t('高级启动设置')}</summary>
                          <Fields
                            fields={adapter.connectionFields.filter((f) =>
                              ['command', 'args', 'cwd'].includes(f.key),
                            )}
                            value={connection.config}
                            onChange={(key: string, v: any) =>
                              setConnection({
                                ...connection,
                                config: { ...connection.config, [key]: v },
                              })
                            }
                          />
                        </details>
                      )}
                    {adapter.connectionFields.some((f) => f.key === 'apiKeyRef') && (
                      <CredentialInput
                        label="API Key"
                        reference={String(connection.config.apiKeyRef ?? '')}
                        value={secret}
                        onChange={setSecret}
                      />
                    )}
                    <div className="form-actions">
                      <Button
                        onClick={() =>
                          act(async () => {
                            let value = Array.isArray(connection.config.args)
                              ? {
                                  ...connection,
                                  config: {
                                    ...connection.config,
                                    args: connection.config.args.filter((arg) =>
                                      String(arg).trim(),
                                    ),
                                  },
                                }
                              : connection;
                            if (secret) {
                              const reference = 'connection-' + connection.id;
                              await rpc('credentials.save', { reference, secret });
                              value = {
                                ...value,
                                config: { ...value.config, apiKeyRef: reference },
                              };
                            }
                            const saved = await rpc('connections.save', value);
                            connectionBase.current = saved;
                            setConnection(saved);
                            setConnectionCheck(undefined);
                            setCatalog((entries) =>
                              Object.fromEntries(
                                Object.entries(entries).filter(([id]) => id !== saved.id),
                              ),
                            );
                            setSecret('');
                          }, t('服务已保存'))
                        }
                      >
                        {t('保存服务')}
                      </Button>
                      {connections.some((c) => c.id === connection.id) && (
                        <Button
                          secondary
                          disabled={connectionChanged || !connections.some(saved => saved.id === connection.id)}
                          onClick={() =>
                            act(
                              async () =>
                                setConnectionCheck(
                                  await rpc('connections.test', { id: connection.id }),
                                ),
                              t('连接测试完成'),
                            )
                          }
                        >
                          {t(adapter.family === 'api' ? '读取模型目录' : '测试连接')}
                        </Button>
                      )}
                      {connectionCheck && !connectionChanged && (
                        <div className="muted">
                          {connectionCheck.verified !== 'upstream' && <span>{connectionCheck.ok ? t('连接可用') : t('连接不可用')}</span>}
                          {connectionCheck.detail && <small>{t(connectionCheck.detail)}</small>}
                          {['upstream', 'upstream+runtime'].includes(connectionCheck.verified) && (
                            <small>
                              {t('上游模型目录可访问（{count} 个模型）', {
                                count: connectionCheck.modelCount,
                              })}
                            </small>
                          )}
                          {connectionCheck.verified === 'upstream+runtime' && (
                            <small>{t('DSH SDK 初始化正常；未发送推理请求。')}</small>
                          )}
                          {connectionCheck.note && <small>{t(connectionCheck.note)}</small>}
                        </div>
                      )}
                      {adapter.family === 'api' && purpose === 'generation' && !connectionChanged && connections.some(c => c.id === connection.id) &&
                        <Button secondary onClick={() => {
                          const supported = adapter.connectionFields.find(field => field.key === 'protocol')?.options ?? [];
                          const protocol = supported.find(option => !connections.some(c =>
                            (c.serviceId ?? c.id) === (connection.serviceId ?? connection.id) && c.config.protocol === option));
                          pickConnection({ ...connection, id: crypto.randomUUID(), name: (connection.name.slice(0, 66) + ' · ' + (protocol ?? connection.config.protocol)),
                            serviceId: connection.serviceId ?? connection.id, purposes: ['generation'],
                            config: { ...connection.config, protocol: protocol ?? connection.config.protocol } });
                        }}>{t('添加另一种接口')}</Button>}
                      {connections.some((c) => c.id === connection.id) && (
                        <Button secondary onClick={() => pickModel(createModel(connection))}>
                          {t('选择可用模型')}
                        </Button>
                      )}
                      {connections.some((c) => c.id === connection.id) && (
                        <Button
                          secondary
                          onClick={async () => {
                            if (
                              await confirm({
                                title: t('删除此连接？'),
                                description: t('需先移除连接下的模型配置。'),
                                danger: true,
                                confirmLabel: t('删除连接'),
                              })
                            )
                              await act(async () => {
                                await rpc('connections.delete', { id: connection.id });
                                pickConnection(
                                  connections.find((c) => c.id !== connection.id) ??
                                    createConnection(),
                                );
                              }, t('连接已删除'));
                          }}
                        >
                          {t('删除服务')}
                        </Button>
                      )}
                    </div>
                    {adapter.engine === 'codex' &&
                      connections.some((c) => c.id === connection.id) && (
                        <section className="connection-auth">
                          <h3>{t('Codex 账号')}</h3>
                          <div className="row wrap">
                            <Button
                              secondary
                              onClick={() =>
                                act(
                                  async () =>
                                    setAuth(
                                      await rpc('connections.authenticate', {
                                        id: connection.id,
                                        action: 'status',
                                      }),
                                    ),
                                  t('账号状态已更新'),
                                )
                              }
                            >
                              {t('检查登录')}
                            </Button>
                            <Button
                              secondary
                              onClick={() =>
                                act(async () => {
                                  const login = await rpc('connections.authenticate', {
                                    id: connection.id,
                                    action: 'login',
                                  });
                                  setAuth(login);
                                  if (login.authUrl)
                                    await openCodexLogin(login.authUrl).catch(() => {});
                                }, t('登录已启动'))
                              }
                            >
                              {t('使用 ChatGPT 登录')}
                            </Button>
                          </div>
                          {auth && (
                            <p>
                              {auth.account
                                ? t('已登录')
                                : auth.authUrl
                                  ? t('等待浏览器登录')
                                  : t('尚未登录')}
                              {auth.authUrl && (
                                <>
                                  {' '}
                                  ·{' '}
                                  <a
                                    href={auth.authUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(event) => {
                                      event.preventDefault();
                                      void act(() => openCodexLogin(auth.authUrl));
                                    }}
                                  >
                                    {t('打开官方登录页')}
                                  </a>
                                </>
                              )}
                            </p>
                          )}
                        </section>
                      )}
                  </>
                )}
              </section>
            )}
            {tab === 'models' && (
              <section className="card inference-editor">
                <h2>{t('模型设置')}</h2>
                {!connections.length ? (
                  <p>{t('先添加一个连接，再配置模型。')}</p>
                ) : (
                  <>
                    <label className="field">
                      <span>{t('模型配置名称')}</span>
                      <input
                        value={model.name}
                        onChange={(e) => setModel({ ...model, name: e.target.value })}
                      />
                    </label>
                    <div className="model-service-origin">
                      <span>{modelConnection?.name}</span>
                      <Button secondary onClick={() => pickConnection(modelConnection!)}>
                        {t('服务设置')}
                      </Button>
                    </div>
                    {modelConnection && model.generation.enabled && ['api', 'pi'].includes(modelAdapter?.engine ?? '') &&
                      models.some(saved => saved.id === model.id) && (
                        <ModelGenerationCheck key={model.id} model={model} connection={modelConnection} changed={modelChanged} />
                      )}
                    {!!modelAdapter?.presets.length && (
                      <label className="field">
                        <span>{t('模型模板')}</span>
                        <select
                          aria-label={t('模型模板')}
                          value={template}
                          onChange={(e) => {
                            const preset = modelAdapter.presets.find(
                              (p) => p.id === e.target.value,
                            );
                            setTemplate(e.target.value);
                            if (preset)
                              setModel({
                                ...model,
                                name: preset.name,
                                model: preset.model ?? model.model,
                                generation: preset.generation,
                                embedding: preset.embedding,
                                options: {
                                  ...defaults(modelAdapter.modelSchema),
                                  ...model.options,
                                  ...preset.options,
                                },
                              });
                          }}
                        >
                          <option value="">{t('自定义')}</option>
                          {modelAdapter.presets.map((p) => (
                            <option key={p.id} value={p.id}>
                              {t(p.name)}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {modelAdapter?.engine === 'codex' ? (
                      <>
                        <label className="field">
                          <span>{t('Codex 模型')}</span>
                          <select
                            aria-label={t('Codex 模型')}
                            value={model.model}
                            onChange={(e) => setModel({ ...model, model: e.target.value })}
                          >
                            <option value="">{t('跟随后端默认')}</option>
                            {model.model &&
                              !catalogOptions.some((entry) => entry.id === model.model) && (
                                <option value={model.model}>{model.model}</option>
                              )}
                            {catalogOptions.map((entry) => (
                              <option value={entry.id} key={entry.id}>
                                {entry.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="row wrap">
                          <Button
                            secondary
                            disabled={catalogLoading}
                            onClick={() => void loadModels(model.connectionId, true)}
                          >
                            {t(catalogLoading ? '读取模型中' : '刷新模型列表')}
                          </Button>
                          {catalogIssue && <small className="warning">{catalogIssue}</small>}
                        </div>
                        <details className="advanced-settings">
                          <summary>{t('手动填写模型 ID')}</summary>
                          <label className="field">
                            <span>{t('模型 ID')}</span>
                            <input
                              value={model.model}
                              onChange={(e) => setModel({ ...model, model: e.target.value })}
                            />
                          </label>
                        </details>
                      </>
                    ) : modelAdapter && ['api', 'pi', 'dsh'].includes(modelAdapter.engine) ? (
                      <>
                        <label className="field">
                          <span>{t(modelAdapter.engine === 'dsh' ? 'DSH 模型' : 'API 模型')}</span>
                          <select
                            aria-label={t(modelAdapter.engine === 'dsh' ? 'DSH 模型' : 'API 模型')}
                            value={model.model}
                            onChange={(e) => setModel({ ...model, model: e.target.value })}
                          >
                            <option value="">{t('选择模型')}</option>
                            {model.model &&
                              !catalogOptions.some((entry) => entry.id === model.model) && (
                                <option value={model.model}>{model.model}</option>
                              )}
                            {catalogOptions.map((entry) => (
                              <option value={entry.id} key={entry.id}>
                                {entry.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="row wrap">
                          <Button
                            secondary
                            disabled={catalogLoading}
                            onClick={() => void loadModels(model.connectionId, true)}
                          >
                            {t(catalogLoading ? '读取模型中' : '刷新模型列表')}
                          </Button>
                          {catalogIssue && <small className="warning">{catalogIssue}</small>}
                        </div>
                        <details className="advanced-settings"
                          open={Boolean(catalogIssue) || catalog[model.connectionId]?.length === 0 || undefined}>
                          <summary>{t('手动填写模型 ID')}</summary>
                          <label className="field">
                            <span>{t('模型 ID')}</span>
                            <input
                              aria-label={t('模型 ID')}
                              value={model.model}
                              onChange={(e) => setModel({ ...model, model: e.target.value })}
                            />
                          </label>
                        </details>
                      </>
                    ) : (
                      <label className="field">
                        <span>
                          {modelAdapter?.id === 'local-models.gguf' || purpose === 'transcription'
                            ? t('GGUF 模型文件')
                            : modelAdapter?.family === 'local-runtime'
                              ? t('本地 ONNX 模型路径或 ID')
                              : t('模型 ID')}
                        </span>
                        {modelAdapter?.id === 'local-models.gguf' || purpose === 'transcription' ? (
                          <PathInput
                            label={t('GGUF 模型文件')}
                            value={model.model}
                            onChange={(v: string) => setModel({ ...model, model: v })}
                          />
                        ) : (
                          <input
                            value={model.model}
                            onChange={(e) => setModel({ ...model, model: e.target.value })}
                            placeholder={
                              modelAdapter?.family === 'harness'
                                ? t('留空沿用执行器默认')
                                : undefined
                            }
                          />
                        )}
                      </label>
                    )}
                    {!modelAdapter ? (
                      <p className="warning">
                        {t('接入器已停用；配置仍保留，启用插件后可继续使用。')}
                      </p>
                    ) : (
                      <>
                        <div className="model-capabilities">
                          {purpose === 'generation' && (
                            <section>
                              <h3>{t('支持的输入')}</h3>
                              {inputs('generation', modelAdapter.generation)}
                            </section>
                          )}
                          {purpose === 'embedding' && (
                            <section>
                              <h3>{t('支持的输入')}</h3>
                              {inputs('embedding', modelAdapter.embedding)}
                            </section>
                          )}
                          {purpose === 'reranking' && <p className="muted">{t('相关性重排')}</p>}
                        </div>
                        {purpose === 'generation' && model.generation.enabled && (
                          <details className="form-advanced">
                            <summary>{t('生成参数')}</summary>
                            <div className="form-grid">
                              <ReasoningSelect
                                capabilitiesOnly
                                label="思考能力"
                                value="inherit"
                                style={model.reasoningStyle}
                                connectionId={model.connectionId}
                                model={model.model}
                                reasoningLevels={model.reasoningLevels}
                                onChange={() => {}}
                              />
                              {['api', 'pi'].includes(modelAdapter.engine) && (
                                <label className="field">
                                  <span>{t('API 思考参数格式')}</span>
                                  <select
                                    aria-label={t('API 思考参数格式')}
                                    value={model.reasoningStyle}
                                    onChange={(e) =>
                                      setModel({ ...model, reasoningStyle: e.target.value as any })
                                    }
                                  >
                                    <option value="auto">{t('自动适配')}</option>
                                    <option value="none">{t('不附加参数')}</option>
                                    <option value="effort">reasoning_effort</option>
                                    <option value="enable_thinking">enable_thinking</option>
                                    <option value="chat_template">
                                      chat_template_kwargs.enable_thinking
                                    </option>
                                    <option value="deepseek">DeepSeek</option>
                                  </select>
                                </label>
                              )}
                              {model.reasoningStyle === 'effort' && (
                                <fieldset>
                                  <legend>{t('手动声明支持的思考级别')}</legend>
                                  {['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map(
                                    (level) => (
                                      <label className="inline-toggle" key={level}>
                                        <input
                                          type="checkbox"
                                          checked={
                                            model.reasoningLevels?.includes(level as any) ?? false
                                          }
                                          onChange={(event) => {
                                            const values = event.target.checked
                                              ? [...(model.reasoningLevels ?? []), level]
                                              : model.reasoningLevels?.filter(
                                                  (value) => value !== level,
                                                );
                                            setModel({
                                              ...model,
                                              reasoningLevels: values?.length
                                                ? (values as any)
                                                : undefined,
                                            });
                                          }}
                                        />
                                        {level}
                                      </label>
                                    ),
                                  )}
                                  <small>
                                    {t(
                                      '仅在上游未提供元数据时，按接口文档填写。伙伴与任务分别选择实际使用的强度。',
                                    )}
                                  </small>
                                </fieldset>
                              )}
                              <ReasoningSelect
                                label="默认思考强度"
                                value={model.reasoning}
                                style={model.reasoningStyle}
                                connectionId={model.connectionId}
                                model={model.model}
                                reasoningLevels={model.reasoningLevels}
                                onChange={(reasoning) => setModel({ ...model, reasoning: reasoning as any })}
                              />
                              <p className="muted">{t('自动适配只读取接口声明的能力；上游未提供时，请按接口文档选择参数格式。伙伴与任务可覆盖默认强度。')}</p>
                              <details>
                                <summary>{t('高级生成限制')}</summary>
                              {modelAdapter.engine !== 'codex' && (
                                <label className="field">
                                  <span>{t('单次最大输出 token')}</span>
                                  <input
                                    type="number"
                                    min={64}
                                    aria-label={t('单次最大输出 token')}
                                    value={model.maxOutputTokens ?? ''}
                                    placeholder={t('自动')}
                                    onChange={(e) =>
                                      setModel({
                                        ...model,
                                        maxOutputTokens: e.target.value ? Number(e.target.value) : undefined,
                                      })
                                    }
                                  />
                                  <small>{t('留空自动使用模型声明的输出能力；未声明时使用通用默认值。这是单次响应上限，不限制任务总用量。会话或任务可单独覆盖。')}</small>
                                </label>
                              )}
                              <label className="field">
                                <span>{t('输入文本字符预算')}</span>
                                <input
                                  type="number"
                                  value={model.contextChars}
                                  onChange={(e) =>
                                    setModel({ ...model, contextChars: Number(e.target.value) })
                                  }
                                />
                              </label>
                              </details>
                              {(modelAdapter.family === 'api' || modelAdapter.engine === 'dsh') && (
                                <label className="field">
                                  <span>{t('模型上下文窗口（tokens，可选）')}</span>
                                  <input
                                    type="number"
                                    min={1024}
                                    max={2000000}
                                    value={String(model.options.contextWindowTokens ?? '')}
                                    onChange={(e) => {
                                      const options = { ...model.options };
                                      if (e.target.value)
                                        options.contextWindowTokens = Number(e.target.value);
                                      else delete options.contextWindowTokens;
                                      setModel({ ...model, options });
                                    }}
                                  />
                                </label>
                              )}
                            </div>
                          </details>
                        )}
                        {model.generation.enabled && modelAdapter.engine === 'codex' && (
                          <label className="field">
                            <span>{t('Codex 上下文上限')}</span>
                            <select
                              aria-label={t('Codex 上下文上限')}
                              value={String(model.options.contextWindowTokens ?? '')}
                              onChange={(e) => {
                                const options = { ...model.options };
                                if (e.target.value)
                                  options.contextWindowTokens = Number(e.target.value);
                                else delete options.contextWindowTokens;
                                setModel({ ...model, options });
                              }}
                            >
                              <option value="">{t('使用模型默认上限')}</option>
                              {[
                                ...new Set([
                                  16000,
                                  32000,
                                  64000,
                                  128000,
                                  256000,
                                  ...(typeof model.options.contextWindowTokens === 'number'
                                    ? [model.options.contextWindowTokens]
                                    : []),
                                ]),
                              ]
                                .sort((a, b) => a - b)
                                .map((n) => (
                                  <option key={n} value={n}>
                                    {n.toLocaleString()} token
                                  </option>
                                ))}
                            </select>
                            <small>{t('保存后在 Echo 的 Codex 会话启动或恢复时生效。')}</small>
                          </label>
                        )}
                        {model.embedding.enabled && (
                          <label className="field">
                            <span>
                              {t(
                                modelAdapter.family === 'local-runtime'
                                  ? '预期向量维度（可选）'
                                  : '向量维度（留空使用模型默认）',
                              )}
                            </span>
                            <input
                              type="number"
                              min="1"
                              value={model.embedding.dimensions ?? ''}
                              onChange={(e) =>
                                setCapability('embedding', {
                                  dimensions: e.target.value ? Number(e.target.value) : undefined,
                                })
                              }
                            />
                          </label>
                        )}
                        {modelAdapter.family === 'api' ? (
                          <details className="form-advanced">
                            <summary>{t('接口兼容选项')}</summary>
                            <Fields
                              fields={modelAdapter.modelFields}
                              value={{ ...defaults(modelAdapter.modelSchema), ...model.options }}
                              onChange={(key: string, v: any) =>
                                setModel({ ...model, options: { ...model.options, [key]: v } })
                              }
                            />
                          </details>
                        ) : modelAdapter.modelFields.length > 0 && (
                          <details className="form-advanced">
                          <summary>{t('高级模型设置')}</summary>
                          <Fields
                            fields={modelAdapter.modelFields}
                            value={{ ...defaults(modelAdapter.modelSchema), ...model.options }}
                            onChange={(key: string, v: any) =>
                              setModel({
                                ...model,
                                options: {
                                  ...defaults(modelAdapter.modelSchema),
                                  ...model.options,
                                  [key]: v,
                                },
                              })
                            }
                          />
                          </details>
                        )}
                        <details className="form-advanced">
                          <summary>{t('运行限制')}</summary>
                          <label className="field">
                            <span>{t('超时毫秒')}</span>
                            <input
                              type="number"
                              value={model.timeoutMs}
                              onChange={(e) =>
                                setModel({ ...model, timeoutMs: Number(e.target.value) })
                              }
                            />
                          </label>
                        </details>
                        {references.length > 0 && (
                          <details className="form-advanced">
                            <summary>
                              {t('使用此模型的配置')} · {references.length}
                            </summary>
                            <ul>
                              {references.map((reference) => (
                                <li key={reference.kind + reference.id}>{reference.label}</li>
                              ))}
                            </ul>
                          </details>
                        )}
                        <div className="form-actions">
                          <Button
                            onClick={() =>
                              act(
                                async () => {
                                  setModelFeedback(undefined);
                                  try {
                                    const saved = await rpc<ModelProfile>('profiles.save', model);
                                    modelBase.current = saved;
                                    setModel(current => sameData(current, model) ? saved : current);
                                    setModelFeedback({ message: t('模型已保存'), failed: false });
                                  } catch (error) {
                                    setModelFeedback({ message: (error as Error).message, failed: true });
                                    throw error;
                                  }
                                },
                                t('模型已保存'),
                              )
                            }
                          >
                            {t('保存模型')}
                          </Button>
                          {modelFeedback && (modelFeedback.failed || !modelChanged) && (
                            <p className={modelFeedback.failed ? 'warning' : 'muted'}
                              role={modelFeedback.failed ? 'alert' : 'status'}>{modelFeedback.message}</p>
                          )}
                          {models.some((m) => m.id === model.id) && (
                            <Button
                              secondary
                              onClick={async () => {
                                if (
                                  await confirm({
                                    title: t('删除此模型配置？'),
                                    description: t('请先解除伙伴、会话和任务对此模型的引用。'),
                                    danger: true,
                                    confirmLabel: t('删除模型'),
                                  })
                                )
                                  await act(async () => {
                                    await rpc('profiles.delete', { id: model.id });
                                    pickModel(
                                      models.find((m) => m.id !== model.id) ?? createModel(),
                                    );
                                  }, t('模型已删除'));
                              }}
                            >
                              {t('删除模型')}
                            </Button>
                          )}
                        </div>
                      </>
                    )}
                  </>
                )}
              </section>
            )}
          </div>
        </div>
      )}
      {['core','local-models'].includes(owner) && (
        <details className="card inference-runtime">
          <summary>{t('本地模型运行状态')}</summary>
          <div className="row wrap">
            <Button
              secondary
              onClick={() =>
                act(async () => setRuntime(await rpc('models.resources', {})), t('状态已更新'))
              }
            >
              {t('刷新状态')}
            </Button>
            <Button
              secondary
              onClick={() =>
                act(async () => {
                  await rpc('models.release', {});
                  setRuntime(await rpc('models.resources', {}));
                }, t('空闲模型已释放'))
              }
            >
              {t('释放空闲模型')}
            </Button>
            {runtime && (
              <span>
                {t('已加载')} {runtime.loaded}
              </span>
            )}
          </div>
          {runtime?.models.map((m: any) => (
            <p key={m.model}>
              {m.model} · {m.busy ? t('处理中') : t('空闲')}
            </p>
          ))}
        </details>
      )}
    </>
  );
}

export default function BackendsView(props: any) {
  const kinds = props.data.inference.kinds ?? [
    { id: 'core.language', label: '语言与视觉模型', capability: 'generation' },
  ];
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<{ purpose: string; connectionId?: string; modelId?: string; fresh?: boolean; addModel?: boolean }>();
  const [connecting, setConnecting] = useState(false);
  if (props.embedded || (props.owner && props.owner !== 'core')) return <BackendServices {...props} />;
  const { data } = props;
  const models: ModelProfile[] = data.inference.models;
  const bundled = models.some(model => isBundledEmbedding(model, data.connections));
  const capability = (model: ModelProfile, purpose: string) =>
    Boolean(model[purpose as keyof Pick<ModelProfile, 'generation'|'embedding'|'transcription'|'reranking'>]?.enabled);
  const groups = new Map<string, Connection[]>();
  for (const connection of data.connections as Connection[]) {
    const adapter = data.inference.adapters.find((a: AdapterDescriptor) => a.id === connection.adapterId);
    if (adapter?.workerOnly || connection.deployment === 'harness') continue;
    if (filter && !models.some(m => m.connectionId === connection.id && capability(m, filter)) &&
        !(adapter && connectionForPurpose(connection, adapter, models, filter as any))) continue;
    const group = connection.serviceId ?? connection.id;
    groups.set(group, [...(groups.get(group) ?? []), connection]);
  }
  const open = (purpose: string, connectionId?: string, modelId?: string, fresh = false, addModel = false) =>
    requestNavigation(() => { setConnecting(false); setEditing({ purpose, connectionId, modelId, fresh, addModel }); });
  const add = () => filter && filter !== 'generation' ? open(filter, undefined, undefined, true) : setConnecting(value => !value);
  return <>
    <div className="page-title page-title-actions"><h1>{t('模型服务')}</h1>
      {!editing && <Button onClick={add}>{t('添加服务')}</Button>}
    </div>
    {editing ? <>
      <Button secondary onClick={() => requestNavigation(() => setEditing(undefined))}>{t('返回模型总览')}</Button>
      <BackendServices {...props} embedded purpose={editing.purpose} initialConnectionId={editing.connectionId}
        initialModelId={editing.modelId} newService={editing.fresh} addModel={editing.addModel} />
    </> : <>
      <div className="page-sheets" aria-label={t('模型用途')}>
        {[{ capability: '', label: '全部' }, ...kinds].map(entry => <button key={entry.capability}
          aria-pressed={filter === entry.capability} className={filter === entry.capability ? 'active' : ''}
          onClick={() => { setFilter(entry.capability); setConnecting(false); }}>{t(entry.label)}</button>)}
      </div>
      {connecting && <><QuickModel localRuntime={data.plugins.some((p: any) => p.id === 'local-models' && p.enabled)}
        onReady={async modelId => { await props.act(async () => true); setConnecting(false);
          setEditing({ purpose: 'generation', modelId }); }} />
        <Button secondary onClick={() => open('generation', undefined, undefined, true)}>{t('其他接入器')}</Button></>}
      {!groups.size && <p className="muted">{t('此用途还没有模型服务。')}</p>}
      <div className="model-services-overview">{[...groups].map(([group, endpoints]) => {
        const root = data.connections.find((c: Connection) => c.id === group) ?? endpoints[0];
        return <section className="card" key={group}><h2>{root.name}</h2>
          {endpoints.map(connection => {
            const adapter = data.inference.adapters.find((a: AdapterDescriptor) => a.id === connection.adapterId);
            const entries = models.filter(m => m.connectionId === connection.id && (!filter || capability(m, filter)));
            const purposeFor = (m?: ModelProfile) => filter || kinds.find((k: any) => m && capability(m, k.capability))?.capability ||
              connection.purposes?.[0] || kinds.find((k: any) => adapter?.[k.capability]?.length)?.capability || 'generation';
            return <div key={connection.id} className="model-endpoint">
              <div className="row between"><small>{connection.deployment === 'local' ? t('本地') : t('在线 API')}
                {' · '}{String(connection.config.protocol ?? (adapter ? t(adapter.label) : t('当前不可用')))}</small>
                <Button secondary disabled={!adapter} onClick={() => open(purposeFor(entries[0]), connection.id)}>{t('服务设置')}</Button>
              </div>
              {adapter && <details className="model-add-purpose"><summary>{t('添加模型')}</summary>
                <div className="row wrap">{kinds.filter((k: any) => adapter[k.capability]?.length &&
                  (!filter || k.capability === filter) && (connection.config.protocol !== 'anthropic-messages' || k.capability === 'generation'))
                  .map((k: any) => <Button key={k.id} secondary onClick={() => open(k.capability, connection.id, undefined, false, true)}>{t(k.label)}</Button>)}</div>
              </details>}
              {entries.map(m => <button key={m.id} className="model-overview-row" disabled={!adapter}
                onClick={() => open(purposeFor(m), connection.id, m.id)}>
                <strong>{modelDisplayName(m)}</strong><small>{m.id === data.routes?.['embeddings.encode'] ? t('默认文本索引') :
                  kinds.filter((k: any) => capability(m, k.capability)).map((k: any) => t(k.label)).join(' · ')}</small>
              </button>)}
            </div>;
          })}
        </section>;
      })}</div>
      {(!filter || filter === 'embedding') && !bundled && data.inference.adapters.some((a: any) => a.id === 'local-models.onnx') &&
        <Button secondary onClick={() => props.act(() => rpc('models.restoreBundled'), t('内置模型已就绪'))}>{t('恢复内置模型')}</Button>}
    </>}
  </>;
}
