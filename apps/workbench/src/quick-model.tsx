import { useEffect, useMemo, useState } from 'react';
import { chatServicePresets, localChatModel } from '../../../packages/contracts/chat-setup.ts';
import { modelDisplayName, type ModelPurpose } from '../../../packages/contracts/model-services.ts';
import type { AdapterDescriptor, Connection } from '../../../packages/contracts/inference.ts';
import { t } from './i18n.ts';
import { rpc } from './client.ts';
import { Button, PathInput } from './ui.tsx';
import { CredentialInput } from './credential-input.tsx';
import { defaults, Fields } from './model-fields.tsx';
import { useApp } from './workbench-context.ts';

type Provider = keyof typeof chatServicePresets;
type Mode = 'chat' | 'text' | 'image';
type Props = {
  catalogOwner?: string;
  purpose?: ModelPurpose;
  mode?: Mode;
  backendKinds?: string[];
  inputs?: string[];
  onReady: (id: string) => Promise<void> | void;
  localRuntime?: boolean;
  preferredConnection?: string;
  onDirty?: (dirty: boolean) => void;
  onBusy?: (busy: boolean) => void;
};
export function QuickModel({
  catalogOwner,
  onReady,
  localRuntime,
  preferredConnection,
  purpose = 'generation',
  mode = 'chat',
  inputs,
  backendKinds,
  onDirty,
  onBusy,
}: Props) {
  const { data } = useApp();
  const vision = mode === 'image',
    generation = purpose === 'generation';
  const required =
    inputs ?? (vision ? ['text', 'image'] : purpose === 'transcription' ? ['audio'] : ['text']);
  const adapters: AdapterDescriptor[] = data.inference.adapters.filter(
    (a: AdapterDescriptor) =>
      !a.workerOnly &&
      (!backendKinds || backendKinds.includes(a.engine)) &&
      required.every((m) => (a[purpose] as readonly string[] | undefined)?.includes(m)),
  );
  const api = adapters.some((a) => a.id === 'core.api');
  const local = adapters.filter((a) => a.family === 'local-runtime');
  const services: Connection[] = data.connections.filter(
    (c: Connection) =>
      (generation || c.config.protocol !== 'anthropic-messages') &&
      adapters.some((a) => a.id === c.adapterId),
  );
  const providers = Object.entries(chatServicePresets).filter(([id]) =>
    generation ? !vision || id !== 'deepseek' : id === 'openai' || id === 'ollama',
  );
  const preferred = services.find((c) => c.id === preferredConnection);
  const first = preferred
    ? 'reuse:' + preferred.id
    : services.length > 1
      ? ''
      : services[0]
        ? 'reuse:' + services[0].id
        : generation && api
          ? vision
            ? 'custom'
            : 'deepseek'
          : local[0]
            ? 'adapter:' + local[0].id
            : api
              ? 'custom'
              : '';
  const [source, select] = useState(first);
  const existing = services.find((c) => 'reuse:' + c.id === source);
  const adapter = existing
    ? adapters.find((a) => a.id === existing.adapterId)
    : local.find((a) => 'adapter:' + a.id === source);
  const setupApi = !!source && !source.includes(':');
  const network = setupApi || adapter?.family === 'api';
  const [secret, key] = useState(''),
    [endpoint, address] = useState('');
  const [protocol, format] = useState('openai-completions'),
    [model, choose] = useState('');
  const [name, rename] = useState(''),
    [reasoningStyle, style] = useState('auto');
  const [config, configure] = useState<Record<string, any>>(() =>
    defaults(adapter?.connectionSchema),
  );
  const [options, option] = useState<Record<string, any>>(() => defaults(adapter?.modelSchema));
  const [dimensions, setDimensions] = useState(''),
    [withImage, setImage] = useState(vision);
  const [modalities, setInputs] = useState<string[]>(required);
  const [manual, typeId] = useState(false);
  const [choices, list] = useState<string[]>([]),
    [busy, working] = useState(false),
    [issue, warn] = useState('');
  const [requestId, renew] = useState(() => crypto.randomUUID());
  const [dirty, mark] = useState(false);
  const current =
    existing?.config.endpoint ??
    (source === 'custom' ? endpoint : chatServicePresets[source as Provider]?.endpoint);
  const version = useMemo(
    () => JSON.stringify([source, protocol, endpoint]),
    [source, protocol, endpoint],
  );
  const compatible = existing
    ? data.profiles.filter(
        (p: any) => p.available && p.connectionId === existing.id && p[purpose]?.enabled,
      )
    : [];
  const duplicate = compatible.find(
    (p: any) => p.model === model.trim() && modalities.every((m) => p[purpose].inputs.includes(m)),
  );
  const setup = {
    provider: source,
    secret,
    ...(source === 'custom' ? { endpoint, protocol } : {}),
  };
  useEffect(() => {
    onDirty?.(dirty);
  }, [dirty, onDirty]);
  const changeSource = (next: string) => {
    const saved = services.find((c) => 'reuse:' + c.id === next);
    const a = adapters.find((a) => (saved ? a.id === saved.adapterId : 'adapter:' + a.id === next));
    select(next);
    key('');
    choose('');
    address('');
    rename('');
    format('openai-completions');
    style('auto');
    setInputs(required);
    setDimensions('');
    setImage(vision);
    configure(defaults(a?.connectionSchema));
    option(defaults(a?.modelSchema));
    list([]);
    warn('');
    renew(crypto.randomUUID());
  };
  const run = async (fn: () => Promise<void>) => {
    warn('');
    working(true);
    onBusy?.(true);
    try {
      await fn();
    } catch (e) {
      warn((e as Error).message);
    } finally {
      working(false);
      onBusy?.(false);
    }
  };
  const save = async (probe = false, chosen = model.trim()) => {
    if (!setupApi && !adapter) throw Error(t('当前不可用'));
    const original = duplicate && chosen === model.trim() ? duplicate : undefined;
    if (original && probe) {
      const result = await rpc(mode === 'chat' ? 'profiles.testGeneration' : 'profiles.probe', {
        id: original.id,
        mode,
      });
      if (!result.ok || (mode === 'chat' && !result.continued))
        throw Error(result.image?.error || result.error || t('未通过伙伴工具调用测试。'));
    }
    const saved =
      original ??
      (await rpc('models.connect', {
        catalogOwner,
        purpose,
        model: chosen,
        requestId,
        name,
        reasoningStyle,
        vision: withImage,
        inputs: generation ? undefined : modalities,
        dimensions: dimensions ? Number(dimensions) : undefined,
        options,
        probe: probe ? mode : undefined,
        source: existing
          ? { type: 'reuse', id: existing.id }
          : setupApi
            ? { type: 'api', setup }
            : { type: 'adapter', id: adapter!.id, config },
      }));
    key('');
    mark(false);
    await onReady(saved.id);
  };
  const field = (fields: any[], value: any, apply: (value: any) => void) => (
    <Fields
      fields={fields}
      value={value}
      onChange={(k: string, v: any) => apply({ ...value, [k]: v })}
    />
  );
  const paths = adapter?.modelFields.filter((f) => f.type === 'path') ?? [];
  const advanced = adapter?.modelFields.filter((f) => f.type !== 'path') ?? [];
  const testable = network && generation;
  const canSave = !!source && !!model.trim() && (source !== 'custom' || !!endpoint.trim()) && !busy;
  if (!services.length && !local.length && !api)
    return <p role="status">{t('启用对应插件后即可配置服务。')}</p>;
  return (
    <fieldset className="model-connect" disabled={busy} onChange={() => mark(true)}>
      {!onDirty && (
        <legend>{t(vision ? '连接视觉模型' : generation ? '连接聊天模型' : '连接其他模型')}</legend>
      )}
      <label className="field">
        <span>{t('服务提供商')}</span>
        <select value={source} onChange={(e) => changeSource(e.target.value)}>
          {!first && (
            <option value="" disabled>
              {t('选择服务')}
            </option>
          )}
          {!!services.length && (
            <optgroup label={t('已有连接')}>
              {services.map((row) => (
                <option key={row.id} value={'reuse:' + row.id}>
                  {row.name}
                </option>
              ))}
            </optgroup>
          )}
          {api && (
            <optgroup label={t('新连接')}>
              {providers.map(([id, p]) => (
                <option key={id} value={id}>
                  {p.name}
                </option>
              ))}
              <option value="custom">{t('自定义连接')}</option>
            </optgroup>
          )}
          {!!local.length && (
            <optgroup label={t('本地模型')}>
              {local.map((a) => (
                <option key={a.id} value={'adapter:' + a.id}>
                  {t(a.label)}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      {source && (
        <>
          {existing && (
            <small className="muted">
              {t('复用已有连接和凭据')} {typeof current === 'string' ? current : ''}
            </small>
          )}
          {source === 'custom' && (
            <label className="field">
              <span>API Base URL</span>
              <input
                type="url"
                placeholder="https://…/v1"
                value={endpoint}
                onChange={(e) => {
                  address(e.target.value);
                  key('');
                  list([]);
                }}
              />
            </label>
          )}
          {setupApi && source !== 'ollama' && (
            <CredentialInput
              label="API Key"
              value={secret}
              onChange={(v) => {
                key(v);
                list([]);
              }}
            />
          )}
          {!existing && adapter && field(adapter.connectionFields, config, configure)}
          {!!adapter?.presets.length && (
            <div className="row wrap">
              {adapter.presets
                .filter((p) => p[purpose as 'embedding' | 'generation']?.enabled)
                .map((p) => (
                  <Button
                    key={p.id}
                    secondary
                    onClick={() => {
                      mark(true);
                      choose(p.model ?? '');
                      rename(p.name);
                      option({ ...defaults(adapter.modelSchema), ...p.options });
                      setDimensions(String(p.embedding.dimensions ?? ''));
                    }}
                  >
                    {t(p.name)}
                  </Button>
                ))}
            </div>
          )}
          {adapter?.family === 'local-runtime' ? (
            <PathInput
              label={t(purpose === 'transcription' ? '语音模型文件' : '模型路径或 ID')}
              value={model}
              onChange={(v: string) => {
                mark(true);
                choose(v);
              }}
            />
          ) : (
            <div className="model-id-row">
              <label className="field">
                <span>{t('模型 ID')}</span>
                {choices.length && !manual ? (
                  <select
                    aria-label={t('选择模型')}
                    value={choices.includes(model) ? model : ''}
                    onChange={(e) => {
                      if (e.target.value === ':manual') {
                        typeId(true);
                        choose('');
                      } else choose(e.target.value);
                    }}
                  >
                    <option value="" disabled>
                      {t('选择模型')}
                    </option>
                    {choices.map((id) => (
                      <option key={id}>{id}</option>
                    ))}
                    <option value=":manual">{t('手动填写模型 ID')}</option>
                  </select>
                ) : (
                  <input key={version} value={model} onChange={(e) => choose(e.target.value)} />
                )}
              </label>
              {network && (
                <Button
                  secondary
                  onClick={() =>
                    run(async () => {
                      const entries = existing
                        ? await rpc('connections.models', { id: existing.id, refresh: true })
                        : await rpc('models.setupCatalog', setup);
                      const ids = [...new Set<string>(entries.map((row: any) => row.id))];
                      list(ids);
                      typeId(false);
                      if (ids.length && !ids.includes(model))
                        choose(ids.length === 1 ? ids[0] : '');
                      if (!ids.length) warn(t('目录为空，可手动填写模型 ID。'));
                    })
                  }
                >
                  {t('读取模型列表')}
                </Button>
              )}
            </div>
          )}
          {field(paths, options, option)}
          {duplicate ? (
            <small>
              {t('将直接使用已有模型')} · {modelDisplayName(duplicate)}
            </small>
          ) : (
            <details className="advanced-settings">
              <summary>{t('高级设置')}</summary>
              <label className="field">
                <span>{t('模型配置名称')}</span>
                <input
                  maxLength={100}
                  value={name}
                  placeholder={model}
                  onChange={(e) => rename(e.target.value)}
                />
              </label>
              {source === 'custom' && generation && (
                <label className="field">
                  <span>{t('API 协议')}</span>
                  <select
                    value={protocol}
                    onChange={(e) => {
                      format(e.target.value);
                      list([]);
                    }}
                  >
                    <option value="openai-completions">OpenAI Chat Completions</option>
                    <option value="openai-responses">OpenAI Responses</option>
                    <option value="anthropic-messages">Anthropic Messages</option>
                  </select>
                </label>
              )}
              {network && generation && (
                <>
                  {!vision && (
                    <label className="inline-toggle">
                      <input
                        type="checkbox"
                        checked={withImage}
                        onChange={(e) => {
                          setImage(e.target.checked);
                          setInputs(e.target.checked ? ['text', 'image'] : ['text']);
                        }}
                      />
                      {t('支持图片输入')}
                    </label>
                  )}
                  <label className="field">
                    <span>{t('思考格式')}</span>
                    <select value={reasoningStyle} onChange={(e) => style(e.target.value)}>
                      <option value="auto">{t('自动')}</option>
                      <option value="none">{t('不发送')}</option>
                      <option value="effort">reasoning_effort</option>
                      <option value="enable_thinking">enable_thinking</option>
                      <option value="chat_template">chat_template_kwargs.enable_thinking</option>
                      <option value="deepseek">DeepSeek</option>
                    </select>
                  </label>
                </>
              )}
              {purpose === 'embedding' && (
                <>
                  <label className="field">
                    <span>{t('向量维度')}</span>
                    <input
                      type="number"
                      min={1}
                      max={65536}
                      value={dimensions}
                      onChange={(e) => setDimensions(e.target.value)}
                    />
                  </label>
                  {adapter?.embedding
                    .filter((m) => !required.includes(m))
                    .map((m) => (
                      <label key={m} className="inline-toggle">
                        <input
                          type="checkbox"
                          checked={modalities.includes(m)}
                          onChange={(e) =>
                            setInputs(
                              e.target.checked
                                ? [...modalities, m]
                                : modalities.filter((x) => x !== m),
                            )
                          }
                        />
                        {m}
                      </label>
                    ))}
                </>
              )}
              {field(advanced, options, option)}
            </details>
          )}
          {source === 'ollama' && localRuntime && generation && !vision && (
            <details>
              <summary>{t('下载本地聊天模型')}</summary>
              <p>
                {t(
                  '可选本地聊天模型 Qwen3 4B，下载约 2.5 GB。建议至少 8 GB 内存，需先启动本机 Ollama。',
                )}
              </p>
              <a href="https://ollama.com/download/windows" target="_blank" rel="noreferrer">
                {t('获取 Ollama')}
              </a>{' '}
              <Button
                secondary
                onClick={() =>
                  run(async () => {
                    const result = await rpc('local-models.installChat', { confirmed: true });
                    await save(false, result.model);
                  })
                }
              >
                {t('下载并使用')} {localChatModel}
              </Button>
            </details>
          )}
          {testable && (
            <small className="muted">
              {t(
                mode === 'image'
                  ? '测试只发送示例图，不采集屏幕，可能产生费用。'
                  : '测试使用示例内容，可能产生模型费用。',
              )}
            </small>
          )}
          {busy && <span role="status">{t('正在处理…')}</span>}
          {issue && (
            <p role="alert" className="warning">
              {issue}
            </p>
          )}
          <div className="form-actions">
            <Button secondary={testable} disabled={!canSave} onClick={() => run(() => save())}>
              {t('使用此模型')}
            </Button>
            {testable && (
              <Button disabled={!canSave} onClick={() => run(() => save(true))}>
                {t('测试并使用')}
              </Button>
            )}
          </div>
        </>
      )}
    </fieldset>
  );
}
