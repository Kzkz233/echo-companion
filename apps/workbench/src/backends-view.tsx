import {confirmLaunch} from './launch-control.tsx';
import { AppTime } from './message-time.tsx';
import { locations, requiredRefs, usageSummary, deletionHint, confirmModelRemoval } from './model-key.tsx';
import { Fields, defaults } from './model-fields.tsx';
import { CredentialInput } from './credential-input.tsx';
import { openCodexLogin } from './account-login.ts';
import {
  connectionForPurpose,
  modelDisplayName,
} from '../../../packages/contracts/model-services.ts';
import { useEffect } from 'react';
import { useRef, useState } from 'react';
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
export default function BackendServices({
  data,
  act,
  owner = 'core',
  purpose = 'generation',
  areaModelIds,focused=false, onSaved, onDirty, onDeleted, embedded = false, initialConnectionId, initialModelId, newService = false, addModel = false,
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
    const scoped=!areaModelIds || !data.inference.models.some((m:ModelProfile)=>m.connectionId===connection.id) ||
      data.inference.models.some((m:ModelProfile)=>m.connectionId===connection.id&&areaModelIds.has(m.id));
    return scoped && (!groupId || (connection.serviceId ?? connection.id) === groupId) && adapter && (connection.id === initialConnectionId || connectionForPurpose(connection, adapter, data.inference.models, purpose));
  });
  const visibleModels = data.inference.models.filter(
    (model: ModelProfile) =>
      (!areaModelIds||areaModelIds.has(model.id)) && visibleConnections.some((connection: Connection) => connection.id === model.connectionId) &&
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
      ...(a?.defaultModel ? {model:a.defaultModel} : {}),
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
    [manualLaunch, setManualLaunch]=useState(false),
    [connectionCheck, setConnectionCheck] = useState<any>(),
    [catalog, setCatalog] = useState<Record<string, ModelListing[]>>({}),
    [catalogIssue, setCatalogIssue] = useState(''),
    [catalogLoading, setCatalogLoading] = useState(false),
    [modelFeedback, setModelFeedback] = useState<{ message: string; failed: boolean }>();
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
  useEffect(()=>onDirty?.(tab==='models'?modelChanged:connectionChanged),[modelChanged,connectionChanged,tab,onDirty]);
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
      if (ticket === catalogRequest.current && (models.length || refresh || !modelAdapter?.modelCatalogManual))
        setCatalog((all) => ({ ...all, [id]: models }));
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
      !focused && modelAdapter?.modelCatalogProvider &&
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
  const places = locations(references,data,model.id);
  const blocked = deletionHint(references,data,model.id);
  const defaultModel = modelAdapter?.defaultModel ?? '';
  const selectorLabel = t(modelAdapter?.engine === 'codex' ? 'Codex 模型' :
    modelAdapter?.engine === 'dsh' ? 'DSH 模型' : modelAdapter?.workerOnly ? '工作端模型' : 'API 模型');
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
          {!focused && <aside className="card inference-list">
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
          </aside>}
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
                    {adapter.engine === 'agy' && <p className="muted">{t('使用已登录的 Antigravity CLI，启动时启用沙箱。未登录时请先运行 agy login。')}</p>}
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
                          {!connections.some(c=>c.id===connection.id)&&<label className="inline-toggle"><input type="checkbox" checked={manualLaunch} onChange={e=>setManualLaunch(e.target.checked)}/>{t('仅手动启动')}</label>}
                          {adapter.launchPresets?.map(preset=><Button secondary key={preset.command}
                            onClick={()=>{setConnection({...connection,name:preset.name,config:{...connection.config,command:preset.command,args:preset.args}});setConnectionCheck(undefined)}}>
                            {t('填入已安装的工作端')} · {preset.name}
                          </Button>)}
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
                        onClick={async () => {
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
                            let launch: {automatic:boolean;revision:string}|undefined;
                            if(adapter.workerOnly){
                              const existing=connections.some(c=>c.id===connection.id);
                              const automatic=existing ? await rpc('workers.launchInfo',{id:connection.id}).then((r:any)=>!r.manual).catch(()=>false):!manualLaunch;
                              launch=await act(()=>confirmLaunch(value,confirm,automatic),'',false);
                              if(!launch)return;
                            }
                            await act(async()=>{
                            if (secret) {
                              const reference = 'connection-' + connection.id;
                              await rpc('credentials.save', { reference, secret });
                              value = {
                                ...value,
                                config: { ...value.config, apiKeyRef: reference },
                              };
                            }
                            const saved = await rpc('connections.save', {...value,...(launch&&{launch})});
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
                        }}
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
                          {t(adapter.family === 'api' ? '读取模型目录' : adapter.workerOnly ? '启动一次并检查' : '测试连接')}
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
                      {!focused && <Button secondary onClick={() => pickConnection(modelConnection!)}>
                        {t('服务设置')}
                      </Button>}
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
                    {modelAdapter?.modelCatalogProvider ? (
                      <>
                        <label className="field">
                          <span>{selectorLabel}</span>
                          <select
                            aria-label={selectorLabel}
                            value={model.model || defaultModel}
                            onChange={(e) => setModel({ ...model, model: e.target.value })}
                          >
                            <option value={defaultModel}>{t(defaultModel ? '工作端默认模型' :
                              modelAdapter.engine === 'codex' ? '跟随后端默认' : '选择模型')}</option>
                            {model.model && model.model !== defaultModel &&
                              !catalogOptions.some((entry) => entry.id === model.model) && (
                                <option value={model.model}>{model.model}</option>
                              )}
                            {catalogOptions.filter(row => row.id !== defaultModel).map((entry) => (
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
                            {t(catalogLoading ? '读取模型中' : modelAdapter.modelCatalogManual && !catalogOptions.length
                              ? '读取工作端模型' : '刷新模型列表')}
                          </Button>
                          {catalogIssue && <small className="warning">{catalogIssue}</small>}
                          {modelAdapter.modelCatalogManual && !catalogIssue && !catalogLoading &&
                            <small className="muted">{t(catalog[model.connectionId]?.length === 0
                              ? '目录为空，可手动填写模型 ID。' : '读取时会启动已配置的工作端，不发送对话。')}</small>}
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
                    {modelAdapter?.modelCatalogManual && model.generation.enabled && (
                      <ReasoningSelect
                        key={JSON.stringify([model.connectionId, model.model])}
                        label="默认思考强度"
                        manualWorker
                        value={model.reasoning}
                        connectionId={model.connectionId}
                        model={model.model || defaultModel}
                        onChange={(reasoning) => setModel({ ...model, reasoning: reasoning as any })}
                      />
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
                              {!modelAdapter.modelCatalogManual && <ReasoningSelect
                                capabilitiesOnly
                                label="思考能力"
                                value="inherit"
                                style={model.reasoningStyle}
                                connectionId={model.connectionId}
                                model={model.model}
                                reasoningLevels={model.reasoningLevels}
                                onChange={() => {}}
                              />}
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
                              {!modelAdapter.modelCatalogManual && <ReasoningSelect
                                label="默认思考强度"
                                value={model.reasoning}
                                style={model.reasoningStyle}
                                connectionId={model.connectionId}
                                model={model.model}
                                reasoningLevels={model.reasoningLevels}
                                onChange={(reasoning) => setModel({ ...model, reasoning: reasoning as any })}
                              />}
                              {modelAdapter.family === 'api' && <p className="muted">{t('自动适配只读取接口声明的能力；上游未提供时，请按接口文档选择参数格式。伙伴与任务可覆盖默认强度。')}</p>}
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
                        {places.length > 0 && (
                          <details className="form-advanced">
                            <summary>
                              {t('使用此模型的配置')} · {places.length}
                            </summary>
                            <ul>
                              {places.map(place => <li key={place}>{place}</li>)}
                            </ul>
                          </details>
                        )}
                        <div className="form-actions">
                          <Button
                            disabled={!modelChanged && models.some(m=>m.id===model.id)}
                            onClick={async () => {
                              if (models.some(m=>m.id===model.id)) {
                                let refs;
                                try { refs=await rpc('inference.references',{id:model.id}); }
                                catch(e){setModelFeedback({message:(e as Error).message,failed:true});return}
                                setReferences(refs);
                                const affected=locations(requiredRefs(refs),data,model.id);
                                const { name: _oldName, ...before } = modelBase.current;
                                const { name: _newName, ...after } = model;
                                if(affected.length && !sameData(before,after) && !await confirm({title:t('修改共享模型？'),
                                  description:<><p>{t('以下位置会同时受到影响')}</p>{usageSummary(affected)}</>}))return;
                              }
                              return act(
                                async () => {
                                  setModelFeedback(undefined);
                                  try {
                                    const saved = await rpc<ModelProfile>('profiles.save', model);
                                    modelBase.current = saved;
                                    onSaved?.(saved.id);
                                    setModel(current => sameData(current, model) ? saved : current);
                                    setModelFeedback({ message: t('模型已保存'), failed: false });
                                  } catch (error) {
                                    setModelFeedback({ message: (error as Error).message, failed: true });
                                    throw error;
                                  }
                                },
                                t('模型已保存'),
                              );
                            }}
                          >
                            {t('保存模型')}
                          </Button>
                          {modelFeedback && (modelFeedback.failed || !modelChanged) && (
                            <p className={modelFeedback.failed ? 'warning' : 'muted'}
                              role={modelFeedback.failed ? 'alert' : 'status'}>{modelFeedback.message}</p>
                          )}
                          {!focused && models.some(m=>m.id===model.id) && (
                            <Button secondary onClick={async()=>{
                              try {
                                const refs=await rpc<typeof references>('inference.references',{id:model.id});
                                setReferences(refs);
                                setModelFeedback(undefined);
                                if(deletionHint(refs,data,model.id)) return;
                                const saved=models.find(m=>m.id===model.id)!;
                                const removal=await confirmModelRemoval(saved,refs,confirm);
                                if(!removal)return;
                                await act(async()=>{
                                  try {await rpc('profiles.delete',removal);}
                                  catch(e){setModelFeedback({message:(e as Error).message,failed:true});throw e}
                                  if(onDeleted)onDeleted();
                                  else {modelBase.current=model; setTab('connections');}
                                },t('模型已删除'));
                              } catch(e){setModelFeedback({message:(e as Error).message,failed:true})}
                            }}>{t('删除模型')}</Button>
                          )}
                          {!focused && blocked && <small className="muted" role="status">{blocked}</small>}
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
    </>
  );
}
