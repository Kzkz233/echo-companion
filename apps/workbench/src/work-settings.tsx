import { useEffect, useState } from 'react';
import { rpc } from './client.ts';
import { t } from './i18n.ts';
import { workerModelChoice } from '../../../packages/contracts/task-model.ts';
import { ModelChoice } from './model-choice.tsx';
import { ReasoningSelect } from './reasoning-select.tsx';

export function WorkContextSettings({ compactOnly = false,personaId, profileId, features, value = {}, onChange }: {
  compactOnly?:boolean;personaId?: string; profileId?: string; features?: string[]; value?: any; onChange: (value: any) => void;
}) {
  const [catalog, setCatalog] = useState<any>({ options: [], compaction: { triggerTokens: 256000, keepRecentPercent: 8 } });
  const [issue, setIssue] = useState('');
  const [models, setModels] = useState<any>();
  useEffect(() => { let alive = true; void rpc('inference.options').then(result => { if (alive) setModels(result); })
    .catch(error => { if (alive) setIssue(error.message); });
    return () => { alive = false; }; }, []);
  useEffect(() => {
    let alive = true;
    if (personaId) void rpc('work.contextOptions', { personaId, features }).then(result => {
      if (alive) { setCatalog(result); setIssue(''); }
    }).catch(error => { if (alive) setIssue(error.message); });
    return () => { alive = false; };
  }, [personaId, JSON.stringify(features)]);
  const selected: string[] = value.contextBlocks ?? catalog.selected ??
    catalog.options.filter((item: any) => item.default).map((item: any) => item.id);
  const selectedModel = models?.profiles?.find((model: any) => model.id ===
    (profileId || value.profileId || models?.defaults?.[personaId ?? '']?.main));
  const hostManaged = selectedModel?.sessionCapabilities?.contextManagement === 'host' || selectedModel?.workerOnly;
  const outputSupported = !hostManaged || selectedModel?.sessionCapabilities?.outputLimit === true;
  return <details className="setup-capability">
    <summary>{t('子任务上下文')}</summary>
    {issue && <p className="warning">{issue}</p>}
    {hostManaged ? <p className="muted">{t('此执行器使用宿主的上下文压缩设置。')}</p> : <label className="field"><span>{t('上下文配置')}</span>
      <select value={value.compaction ? 'custom' : 'inherit'} onChange={event => onChange({ ...value,
        compaction: event.target.value === 'custom' ? catalog.compaction : undefined })}>
        <option value="inherit">{t('沿用伙伴配置')}</option><option value="custom">{t('自定义')}</option>
      </select>
    </label>}
    {!hostManaged && value.compaction && <div className="form-grid">
      <label className="field"><span>{t('压缩触发上限（tokens）')}</span>
        <input type="number" min={1024} max={2000000} value={value.compaction.triggerTokens}
          onChange={event => onChange({ ...value, compaction: { ...value.compaction, triggerTokens: Number(event.target.value) } })} />
      </label>
      <label className="field"><span>{t('压缩后保留原文（%）')}</span>
        <input type="number" min={0.1} max={99.9} step="0.1" value={value.compaction.keepRecentPercent}
          onChange={event => onChange({ ...value, compaction: { ...value.compaction, keepRecentPercent: Number(event.target.value) } })} />
      </label>
    </div>}
    {!compactOnly&&outputSupported && <label className="field"><span>{t('单次模型输出上限（tokens）')}</span>
      <input type="number" min={64} value={value.maxOutputTokens ?? ''}
        placeholder={t('沿用模型配置')} onChange={event => onChange({ ...value,
          maxOutputTokens: event.target.value ? Number(event.target.value) : undefined })} />
    </label>}
    {!compactOnly&&<fieldset className="automation-options"><legend>{t('上下文注入')}</legend>
      {catalog.options.filter((item: any) => !item.required).map((item: any) => <label className="inline-toggle" key={item.id}>
        <input type="checkbox" disabled={item.required} checked={item.required || selected.includes(item.id)}
          onChange={event => onChange({ ...value, contextBlocks: event.target.checked
            ? [...new Set([...selected, item.id])] : selected.filter(id => id !== item.id) })} />
        {t(item.label)}
      </label>)}
      {value.contextBlocks && <button type="button" className="text-button"
        onClick={() => onChange({ ...value, contextBlocks: undefined })}>{t('恢复默认')}</button>}
    </fieldset>}
  </details>;
}

export function WorkExecutionSettings({ personaId, initialPolicy, mainProfileId, features, value = {}, onChange }: {
  personaId?: string; initialPolicy?: any; mainProfileId?: string; features?: string[]; value?: any; onChange: (value: any) => void;
}) {
  const [policy, setPolicy] = useState<any>();
  const [issue, setIssue] = useState('');
  const [models, setModels] = useState<any>();
  useEffect(() => {
    let alive = true;
    if (personaId) void Promise.all([initialPolicy ? Promise.resolve({ configurations: { delegation: initialPolicy } }) :
      rpc<any>('persona.character.read', { id: personaId }),
      rpc<any>('inference.options')])
      .then(([result, models]) => { if (alive) {
        setPolicy(result.configurations.delegation); setModels(models); setIssue('');
      } })
      .catch(error => { if (alive) setIssue(error.message); });
    return () => { alive = false; };
  }, [personaId, JSON.stringify(initialPolicy), JSON.stringify(features)]);
  const main = mainProfileId || models?.defaults?.[personaId ?? '']?.main;
  const executionModel = workerModelChoice(value.profileId, main, policy).profileId;
  const sandboxed=!!models?.profiles?.find((p:any)=>p.id===executionModel)?.executor?.capabilities?.nativeSandbox;
  return <>
    <ModelChoice executor label="执行方式" personaId={personaId} value={value.profileId ?? ''}
      disabled={policy?.selectionMode === 'fixed'}
      inheritLabel={policy?.selectionMode === 'fixed' && policy.fixedProfileId ? '伙伴委派设置' : '使用主会话模型'}
      inheritValue={workerModelChoice(undefined, main, policy).profileId}
      data={models && { profiles: models.profiles.filter((model: any) => model.id === main ||
        policy?.allowedProfileIds?.includes(model.id)), inference: models }}
      onChange={profileId => onChange({ ...value, profileId: profileId || undefined })} />
    <details className="setup-capability">
    <summary>{t('执行设置')}</summary>
    {issue && <p className="warning">{issue}</p>}
    <ReasoningSelect value={value.reasoning ?? 'inherit'} personaId={personaId} profileId={executionModel}
      onChange={reasoning => onChange({ ...value, reasoning })} />
    <label className="field"><span>{t('工作目录')}</span>
      <select value={value.projectDirectory ?? ''} onChange={event => onChange({ ...value, projectDirectory: event.target.value || undefined })}>
        <option value="">{t('跟随伙伴默认')}</option>
        {(policy?.workspaces ?? []).map((root: any) => <option key={root.path} value={root.path}>{root.path}</option>)}
      </select>
    </label>
    <label className="inline-toggle"><input type="checkbox" checked={value.fullAccess || value.write || false}
      disabled={value.fullAccess === true || policy?.approvals === 'deny'}
      onChange={event => onChange({ ...value, write: event.target.checked })} />{t('允许修改文件')}</label>
    <label className="field"><span>{t('执行时限（分钟）')}</span>
      <input type="number" min={policy?.timeoutMinutes ? 1 : 0} max={policy?.timeoutMinutes || undefined}
        value={value.timeoutMinutes ?? policy?.timeoutMinutes ?? 0}
        onChange={event => onChange({ ...value, timeoutMinutes: event.target.value === '' ? undefined : Number(event.target.value) })} />
      {!policy?.timeoutMinutes && <small>{t('0 表示不限时。')}</small>}
    </label>
    <details><summary>{t('高级执行设置')}</summary>
      {policy?.allowFullAccess && <label className="inline-toggle"><input type="checkbox" checked={value.fullAccess ?? false}
        onChange={event => onChange({ ...value, fullAccess: event.target.checked })} />{t('本机完全访问')}</label>}
      {policy?.terminal && <label className="inline-toggle"><input type="checkbox" checked={policy.approvals==='ask'&&(value.terminal??sandboxed)}
        disabled={!(sandboxed||value.write || value.fullAccess) || policy.approvals !== 'ask'}
        onChange={event => onChange({ ...value, terminal: event.target.checked })} />{t('允许终端命令')}</label>}
      {(policy?.workspaces ?? []).map((root: any) => <label className="field" key={root.path}><span>{root.path}</span>
        <select value={(value.workspaces ?? []).find((item: any) => item.path === root.path)?.write ? 'write' :
          (value.workspaces ?? []).some((item: any) => item.path === root.path) ? 'read' : 'none'}
          onChange={event => onChange({ ...value, workspaces: [...(value.workspaces ?? []).filter((item: any) => item.path !== root.path),
            ...(event.target.value === 'none' ? [] : [{ path: root.path, write: event.target.value === 'write' }])] })}>
          <option value="none">{t('不使用')}</option><option value="read">{t('只读')}</option>
          <option value="write" disabled={!root.write || !(value.write || value.fullAccess)}>{t('读写')}</option>
        </select>
      </label>)}
    </details>

    <WorkContextSettings personaId={personaId} profileId={executionModel} features={features} value={value} onChange={onChange} />
  </details></>;
}
