import { useEffect, useRef, useState } from 'react';
import { rpc } from './client.ts';
import { t } from './i18n.ts';
import { Icon } from './ui.tsx';
import { type ReasoningSupport } from '../../../packages/contracts/reasoning.ts';

const labels = {
  inherit: '跟随后端默认',
  off: '关闭思考',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
};
export function ReasoningSelect({
  value,
  onChange,
  label = '思考强度',
  inheritLabel = labels.inherit,
  profileId,
  connectionId,
  model,
  taskId,
  personaId,
  disabled,
  compact = false,
  support: supplied,
  capabilitiesOnly = false,
  manualWorker = false,
  style,
  reasoningLevels,
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  inheritLabel?: string;
  disabled?: boolean;
  compact?: boolean;
  profileId?: string;
  connectionId?: string;
  model?: string;
  taskId?: string;
  personaId?: string;
  support?: ReasoningSupport;
  capabilitiesOnly?: boolean;
  manualWorker?: boolean;
  style?: string;
  reasoningLevels?: ReasoningSupport['levels'];
}) {
  const [result, setResult] = useState<{
    key: string;
    revision: number;
    support?: ReasoningSupport;
    issue?: string;
    status?: string;
    cached?: boolean;
  }>();
  const [revision, refresh] = useState(0);
  const consumed = useRef(0);
  const key = JSON.stringify([profileId, connectionId, model, taskId, personaId, style, reasoningLevels]);
  const current = result?.key === key ? result : undefined;
  const loading = !supplied && !!(profileId || (connectionId && model) || taskId) && current?.revision !== revision;
  const support = supplied ?? current?.support;
  useEffect(() => {
    let active = true;
    const explicit = consumed.current !== revision;
    consumed.current = revision;
    if (supplied || !(profileId || (connectionId && model) || taskId)) return;
    void rpc<{ reasoning: ReasoningSupport | null; status?: string; issue?: string; cached?: boolean }>(
      'profiles.reasoning',
      {
        profileId,
        connectionId,
        model,
        taskId,
        personaId,
        style,
        reasoningLevels,
        refresh: explicit,
      },
    )
      .then((data) => {
        if (active)
          setResult({
            key,
            revision,
            support: data.reasoning ?? undefined,
            status: data.status,
            issue: data.issue,
            cached: data.cached,
          });
      })
      .catch((error) => {
        if (active) setResult({ key, revision, issue: error.message });
      });
    return () => {
      active = false;
    };
  }, [key, revision, supplied]);
  const levels = support?.levels ?? [];
  const alias = support?.aliases?.[value];
  const unsupported = !!support && value !== 'inherit' && !levels.includes(value as any) && !alias;
  const levelLabel = (level: string) =>
    support?.kind === 'toggle' && level !== 'off'
      ? t('开启思考')
      : t(labels[level as keyof typeof labels] ?? level);
  const select = (
    <select
      aria-label={t(label)}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="inherit">{t(inheritLabel)}</option>
      {value !== 'inherit' && !levels.includes(value as any) && (
        <option value={value} disabled={unsupported}>
          {t(value === 'inherit' ? inheritLabel : labels[value as keyof typeof labels] ?? value)}
          {alias
            ? ' → ' + t(labels[alias])
            : ' · ' + t(support ? '当前模型不支持' : '支持情况未确认')}
        </option>
      )}
      {levels.map((level) => (
        <option value={level} key={level}>
          {levelLabel(level)}
        </option>
      ))}
    </select>
  );
  if (compact)
    return (
      <label
        className={'reasoning-compact' + (unsupported ? ' warning' : '')}
        title={
          t(label) +
          ' · ' +
          t(value === 'inherit' ? inheritLabel : labels[value as keyof typeof labels] ?? value) +
          (unsupported
            ? '\n' + t('当前模型不支持')
            : !support && current
              ? '\n' + t('未提供思考支持项，可按接口文档手动设置。')
              : '')
        }
      >
        <Icon name="reasoning" size={15} />
        {select}
      </label>
    );
  return (
    <label className="field">
      <span>{t(label)}</span>
      {capabilitiesOnly ? (
        <div className="row wrap">
          {levels.map((level) => (
            <span className="state-pill" key={level}>
              {levelLabel(level)}
            </span>
          ))}
        </div>
      ) : (
        select
      )}
      {!support && current && !capabilitiesOnly && !manualWorker && (
        <small className="muted">{t('未声明思考能力；可在模型的生成参数中选择兼容格式并声明支持级别。')}</small>
      )}
      {support ? (
        <small className={unsupported ? 'warning' : 'muted'}>
          {t(
            unsupported
              ? '保留原设置，请选择当前模型支持的强度。'
              : support.source === 'host'
                ? '支持项来自宿主模型目录'
                : support.source === 'catalog'
                  ? '支持项来自已核对的接口文档'
                  : support.source === 'manual'
                    ? '支持项来自所选兼容方案'
                    : '支持项来自上游模型目录',
          )}
        </small>
      ) : (
        current && (!manualWorker || current.issue || revision > 0) && (
          <small className={current.issue ? 'warning' : 'muted'}>
            {t(
              current.status === 'not-listed'
                ? '当前模型未出现在上游目录中'
                : current.issue
                  ? '读取模型支持项失败'
                  : '上游未提供思考能力元数据',
            )}
            {current.issue ? ' · ' + current.issue : ''}
          </small>
        )
      )}
      {support && current?.issue && (
        <small className="warning">{t(current.cached ? '刷新失败，暂用上次读取的支持项。' : '读取模型支持项失败')}
          {' · ' + current.issue}</small>
      )}
      {!supplied && (profileId || connectionId || taskId) && (
        <button
          type="button"
          className="text-button"
          disabled={disabled || loading}
          onClick={() => refresh((n) => n + 1)}
        >
          {t(loading ? '正在读取思考支持项…' : manualWorker ? '读取此模型的思考档位' : '刷新思考支持项')}
        </button>
      )}
    </label>
  );
}
