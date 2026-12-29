import { lazy, Suspense, useEffect, useState } from 'react';
import { modelDisplayName, type ModelPurpose } from '../../../packages/contracts/model-services.ts';
import { t } from './i18n.ts';
import { useApp } from './workbench-context.ts';
import { rpc } from './client.ts';
import { Button, Icon } from './ui.tsx';
import { modelEligible } from './model-eligibility.ts';
import { QuickModel } from './quick-model.tsx';
import { KeyEditor } from './model-key.tsx';
import { ModelDialog } from './model-dialog.tsx';

const AdvancedEditor = lazy(() => import('./backends-view.tsx'));
const purposes: Record<string, ModelPurpose> = {
  generate: 'generation',
  embed: 'embedding',
  transcribe: 'transcription',
  rerank: 'reranking',
};
const display = (p: any) =>
  [...new Set([modelDisplayName(p), p.connectionName].filter(Boolean))].join(' · ');

export function ModelChoice({
  value = '',
  onChange,
  label = '语言模型',
  executor = false,
  data,
  taskId,
  inherit = true,
  inheritLabel = '跟随伙伴默认',
  inheritValue,
  showInheritedModel = true,
  mainOnly = false,
  personaId,
  backendKinds,
  disabled = false,
  restrictSetup = false,
}: {
  value?: string;
  onChange: (value: string) => void;
  label?: string;
  executor?: boolean;
  data?: any;
  taskId?: string;
  inherit?: boolean;
  inheritLabel?: string;
  inheritValue?: string;
  showInheritedModel?: boolean;
  mainOnly?: boolean;
  personaId?: string;
  backendKinds?: string[];
  disabled?: boolean;
  restrictSetup?: boolean;
}) {
  const app = useApp();
  const host = app?.data ?? data;
  const catalog = data?.inference ?? host?.inference;
  const profiles: any[] = data?.profiles ?? host?.profiles ?? [];
  const tasks = catalog?.tasks ?? [];
  const task = tasks.find((row: any) => row.id === taskId);
  const role = personaId ? catalog?.defaults?.[personaId] : undefined;
  const inherited =
    inheritValue ??
    (role ? (!mainOnly && taskId ? role.routes?.[taskId] : undefined) || role.main : undefined);
  const hasInheritance = inheritValue !== undefined || Boolean(personaId);
  const eligible = profiles.filter((p) => modelEligible(p, { taskId, executor, backendKinds }));
  const canInherit = inherit && (!hasInheritance || eligible.some((p) => p.id === inherited));
  const selected =
    profiles.find((p) => p.id === value) ?? host?.profiles?.find((p: any) => p.id === value);
  const inheritedProfile = showInheritedModel
    ? profiles.find((p) => p.id === inherited)
    : undefined;
  const effective = value ? selected : inherit ? inheritedProfile : undefined;
  const purpose = purposes[task?.operation] ?? 'generation';
  const vision = task?.inputs?.includes('image') ?? false;
  const mode = vision
    ? 'image'
    : task && task.execution !== 'session' && !executor
      ? 'text'
      : 'chat';
  const compatible = effective && eligible.some((p) => p.id === effective.id);
  const connection = host?.connections?.find((row: any) => row.id === effective?.connectionId);
  const adapter = host?.inference?.adapters.find((row: any) => row.id === connection?.adapterId);
  const setup =
    !disabled &&
    !restrictSetup &&
    task?.inlineSetup !== false &&
    (!taskId || !!task) &&
    (!executor || !!task);
  const [dialog, open] = useState<'new' | 'info' | 'advanced' | 'key'>();
  const [busy, working] = useState(false),
    [dirty, mark] = useState(false);
  const [issue, warn] = useState(''),
    [status, result] = useState('');
  const close = () => {
    open(undefined);
    mark(false);
    warn('');
    result('');
  };
  useEffect(() => {
    result('');
    warn('');
  }, [effective?.id]);
  const probe = async () => {
    working(true);
    warn('');
    result('');
    try {
      const r = await rpc(mode === 'chat' ? 'profiles.testGeneration' : 'profiles.probe', {
        id: effective.id,
        mode,
      });
      if (!r.ok || (mode === 'chat' && !r.continued))
        throw Error(r.image?.error || r.error || t('未通过伙伴工具调用测试。'));
      result(t(vision ? '测试图识别正确' : '测试通过'));
    } catch (e) {
      warn((e as Error).message);
    } finally {
      working(false);
    }
  };
  const emptyLabel = hasInheritance
    ? inheritLabel
    : inheritLabel === '跟随伙伴默认'
      ? '未选择'
      : inheritLabel;
  const groups = new Map<string, any[]>();
  for (const profile of eligible) {
    const group = profile.workerOnly
      ? profile.connectionName || profile.executor?.label || profile.kind
      : '';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(profile);
  }
  const options = (rows: any[], worker = false) =>
    rows.map((p) => (
      <option key={p.id} value={p.id}>
        {worker ? modelDisplayName(p) : display(p)}
      </option>
    ));
  const caption = t(label);
  const canEdit = setup && !!adapter && !effective?.workerOnly && !!effective;
  const canTest = compatible && adapter?.family === 'api' && purpose === 'generation';
  let destination = '';
  try {
    destination = new URL(connection.config.endpoint).origin;
  } catch {}
  return (
    <div className="model-choice">
      <div className="model-choice-row">
        <label className="field">
          <span>{caption}</span>
          <select
            aria-label={caption}
            value={value}
            disabled={disabled}
            onChange={(event) => {
              const next = event.currentTarget.value;
              if (next === ':connect') open('new');
              else onChange(next);
            }}
          >
            <option value="" disabled={!canInherit}>
              {t(inherit ? emptyLabel : '选择模型')}
              {inherit && inheritedProfile ? ' · ' + display(inheritedProfile) : ''}
              {inherit && hasInheritance && !canInherit ? ' · ' + t('当前不可用') : ''}
            </option>
            {groups.size === 1 && groups.has('')
              ? options(eligible)
              : [...groups].map(([group, rows]) => (
                  <optgroup key={group || ':embedded'} label={group || t('内置执行器')}>
                    {options(rows, !!group)}
                  </optgroup>
                ))}
            {value && !eligible.some((p) => p.id === value) && (
              <option value={value} disabled>
                {selected ? modelDisplayName(selected) : value} · {t('当前不可用')}
              </option>
            )}
            {setup && <option value=":connect">＋ {t('连接其他模型')}</option>}
          </select>
        </label>
        {canEdit && (
          <button
            type="button"
            className="icon-button model-options"
            title={t('模型详情')}
            aria-label={caption + ' · ' + t('模型详情')}
            onClick={() => open('info')}
          >
            <Icon name="settings" size={18} />
          </button>
        )}
      </div>
      {vision && compatible && (
        <small className="muted">
          {t('截图接收方')} · {destination || connection?.name}
          {canTest && !disabled && (
            <button type="button" className="text-button" onClick={() => open('info')}>
              {t('用示例图测试')}
            </button>
          )}
        </small>
      )}

      {!compatible && (value || hasInheritance) && (
        <small className="warning">
          {t(
            value
              ? '所选模型当前不可用，请重新选择。'
              : '默认模型不可用于此任务，请指定兼容的模型。',
          )}
        </small>
      )}
      {setup && !compatible && (
        <button type="button" className="text-button" onClick={() => open('new')}>
          ＋ {t('连接其他模型')}
        </button>
      )}
      {dialog === 'key' && connection && (
        <KeyEditor connection={connection} cancel={() => open('info')} done={close} />
      )}
      {dialog && dialog !== 'key' && (
        <ModelDialog
          title={dialog === 'new' ? t(vision ? '连接视觉模型' : '连接其他模型') : caption}
          dirty={dirty}
          busy={busy}
          onClose={close}
        >
          {dialog === 'new' ? (
            <QuickModel
              catalogOwner={mode==='chat'?'core':task?.settingsOwner??task?.owner}
              preferredConnection={effective?.connectionId}
              purpose={purpose}
              mode={mode}
              inputs={task?.inputs}
              backendKinds={backendKinds}
              localRuntime={host.plugins?.some((p: any) => p.id === 'local-models' && p.enabled)}
              onDirty={mark}
              onBusy={working}
              onReady={async (id) => {
                await app.refresh();
                onChange(id);
                close();
              }}
            />
          ) : dialog === 'advanced' ? (
            <Suspense fallback={<p>{t('正在处理…')}</p>}>
              <AdvancedEditor
                key={effective.id}
                data={host}
                embedded
                focused
                purpose={purpose}
                initialModelId={effective.id}
                initialConnectionId={connection.id}
                onDirty={mark}
                onSaved={close}
                act={async (fn: () => Promise<any>) => {
                  working(true);
                  warn('');
                  try {
                    await fn();
                    await app.refresh();
                  } catch (e) {
                    warn((e as Error).message);
                  } finally {
                    working(false);
                  }
                }}
              />
            </Suspense>
          ) : (
            <div className="model-info">
              <strong>{display(effective)}</strong>
              {effective.name !== effective.model && (
                <small>
                  {t('模型 ID')} · {effective.model}
                </small>
              )}
              {destination && <code>{destination}</code>}
              {vision && <p>{t('截图仅发送到此处选定的服务。更换服务后需重新确认。')}</p>}
              {canTest && (
                <>
                  <p className="muted">
                    {t(
                      vision
                        ? '测试只发送示例图，不采集屏幕，可能产生费用。'
                        : '测试使用示例内容，可能产生模型费用。',
                    )}
                  </p>
                  <Button disabled={busy} onClick={probe}>
                    {t(vision ? '用示例图测试' : mode === 'chat' ? '测试伙伴对话' : '测试模型')}
                  </Button>
                </>
              )}
              <div className="row wrap">
                <Button
                  secondary
                  disabled={busy}
                  onClick={() => {
                    warn('');
                    result('');
                    open('new');
                  }}
                >
                  {t('连接其他模型')}
                </Button>
                {adapter?.family === 'api' && (
                  <Button secondary disabled={busy} onClick={() => open('key')}>
                    {t('更新密钥')}
                  </Button>
                )}
                <Button
                  secondary
                  disabled={busy}
                  onClick={() => {
                    warn('');
                    result('');
                    open('advanced');
                  }}
                >
                  {t('高级设置')}
                </Button>
              </div>
            </div>
          )}
          {status && <p role="status">{status}</p>}
          {issue && (
            <p role="alert" className="warning">
              {issue}
            </p>
          )}
        </ModelDialog>
      )}
    </div>
  );
}
