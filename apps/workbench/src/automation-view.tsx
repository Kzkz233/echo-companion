import { clockValue, followAppTimezone } from '../../../packages/contracts/daily-time.ts';
import { AppTime, useAppTimezone } from './message-time.tsx';

import { useTaskCatalog } from './use-task-catalog.ts';
import { TaskCheckpoints } from './task-failure.tsx';
import { TaskHistory } from './task-history.tsx';
import { OutputTargetsField, OutputHistory } from './output-targets.tsx';
import { lazy, Suspense, type ComponentType, useEffect, useRef, useState } from 'react';
import type {
  AutomationField,
  AutomationItem,
  AutomationType,
} from '../../../packages/kernel/automation.ts';
import { rpc } from './client.ts';
import { t } from './i18n.ts';
import { ReasoningSelect } from './reasoning-select.tsx';
import { TaskModelPreview } from './task-model-details.tsx';
import { ModelChoice } from './model-choice.tsx';
import { taskModelChoice } from '../../../packages/contracts/task-model.ts';
import { WorkExecutionSettings, WorkContextSettings } from './work-settings.tsx';
import {
  Button,
  EmptyState,
  requestNavigation,
  sameData,
  useConfirm,
  useUnsavedChanges,
} from './ui.tsx';

type Draft = { type: string; id: string; settings: Record<string, unknown> };
type Activity = { type: string; id: string };
import { boardTitle } from './companion-activity.ts';
import { automationProgress,hasNextRun } from '../../../packages/contracts/automation-progress.ts';

function fieldGroup(field:AutomationField){
  if(field.group)return field.group;
  if(['model','executor','execution'].includes(field.kind))return '执行模型';
  if(['time','datetime','timezone'].includes(field.kind)||['mode','minutes','hour','minute','missedPolicy','validMinutes'].includes(field.key))return '触发时间';
  if(field.kind==='outputs'||['report','reportPrompt','interactionPrompt','interactionReasoning','reportIntervalSeconds','minBubbleSeconds'].includes(field.key))return '汇报方式';
  if(field.kind==='work-context'||field.kind==='reasoning'||['contextMode','timeoutMinutes'].includes(field.key))return '推理与上下文';
  if(field.advanced&&field.kind==='textarea')return '提示词';
  return field.advanced?'其他选项':'任务内容';
}

export function TaskFieldGroups({fields,render,settings={},compact=false}:{
 compact?:boolean;
 fields:AutomationField[];render:(field:AutomationField)=>React.ReactNode;
 settings?:Record<string,any>;
}){
 const [query,search]=useState('');
 const filter=query.trim().toLocaleLowerCase();
 const groups=new Map<string,AutomationField[]>();
 for(const field of fields){
   const key=compact&&(field.kind==='timezone'||['missedPolicy','validMinutes'].includes(field.key))?'时区与补跑':
     compact&&field.advanced&&field.kind==='textarea'?'提示词':fieldGroup(field);
   if(filter && ![t(key),t(field.label),t(field.description??'')].join(' ').toLocaleLowerCase().includes(filter)) continue;
   const conditions=field.when?[field.when].flat():[];
   if(!conditions.every(rule=>{
     const actual=settings[rule.key]??(rule.value===false?false:undefined);
     return [rule.value].flat().some(v=>Array.isArray(actual)?actual.includes(v):actual===v);
   }))continue;
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key)!.push(field);
 }
 const order=['任务内容','触发时间','汇报方式','执行模型','时区与补跑','推理与上下文','提示词','其他选项'];
 const rank=(key:string)=>order.includes(key)?order.indexOf(key):2.5;
 return <div className="task-index">
   {fields.length>7&&<input type="search" className="task-option-find" placeholder={t('查找任务选项')} aria-label={t('查找任务选项')} value={query} onChange={e=>search(e.target.value)}/>}
   {filter&&!groups.size&&<p>{t('暂无匹配的选项')}</p>}
   {[...groups].sort(([a],[b])=>rank(a)-rank(b)).map(([key,rows])=>{
   const controls=rows.map(f=><div key={f.key} data-setting-key={f.key} className="task-field-slot">{render(f)}</div>);
   if(compact&&['任务内容','触发时间','汇报方式'].includes(key))return <section className="form-grid agenda-basic" key={key} aria-label={t(key)}>{controls}</section>;
   if(key==='执行模型')return <section key={key} className="model-picks">{controls}</section>;
   const labels=rows.map(f=>t(f.label)).join(' · ');
   return <details key={key} open={!!filter||['任务内容','触发时间','汇报方式'].includes(key)} className="task-choice">
     <summary><b>{t(key)}</b><small>{labels}</small></summary>
     <div className="form-grid">{controls}</div>
   </details>
 })}</div>
}

export function TaskField({
  field,
  draft,
  onChange,
  profileId,
  plugins = [],
  workPolicy,
  features,
}: {
  field: AutomationField;
  draft: Draft;
  onChange: (key: string, value: unknown) => void;
  profileId?: string;
  plugins?: { id: string; name: string }[];
  workPolicy?: any;
  features?: string[];
}) {
  const appTimezone = useAppTimezone();
  const value = draft.settings[field.key] ?? (field.kind === 'time' && field.key === 'dailyTime' ? clockValue(draft.settings) : undefined);
  const [openRow, setOpenRow] = useState<number>();
  const optionLabel = (option: { label: string; owner?: string }) =>
    t(option.label) +
    (option.owner
      ? ' (' + t(plugins.find((p) => p.id === option.owner)?.name ?? option.owner) + ')'
      : '');
  const label = field.label
    .split(' · ')
    .map((part) => t(part))
    .join(' · ');
  for (const condition of field.when ? [field.when].flat() : []) {
    const controlling = draft.settings[condition.key] ?? (condition.value === false ? false : undefined);
    const allowed = [condition.value].flat();
    if (!allowed.some(option => Array.isArray(controlling) ? controlling.includes(option) : controlling === option)) return null;
  }
  const options = (field.options ?? []).filter(
    (o) => !field.filterBy || o.scope === draft.settings[field.filterBy],
  );
  if (field.kind === 'timezone') {
    const current = String(value || followAppTimezone);
    const zones = Intl.supportedValuesOf('timeZone');
    const choices = Array.from(new Set(['UTC', ...(current !== followAppTimezone ? [current] : []), ...zones]));
    return <label className="field"><span>{label}</span><select aria-label={label} value={current} onChange={e => onChange(field.key, e.target.value)}>
      <option value={followAppTimezone}>{t('跟随应用时区')} · {appTimezone}</option>
      {choices.map(zone => <option key={zone} value={zone}>{zone}</option>)}
    </select></label>;
  }
  if (field.kind === 'execution') return <WorkExecutionSettings personaId={String(draft.settings.personaId ?? '') || undefined}
    initialPolicy={workPolicy} mainProfileId={profileId} features={features}
    value={value} onChange={next => onChange(field.key, next)} />;
  if (field.kind === 'work-context') return <WorkContextSettings compactOnly={!!field.modelField} personaId={String(draft.settings.personaId ?? '') || undefined}
    profileId={String(draft.settings[field.modelField??'profileId'] ?? profileId ?? '') || undefined} features={features}
    value={draft.settings} onChange={next => {
      const key = ['compaction', 'maxOutputTokens', 'contextBlocks'].find(key => JSON.stringify(next[key]) !== JSON.stringify(draft.settings[key]));
      if (key) onChange(key, next[key]);
    }} />;
  if(field.kind==='outputs')return <OutputTargetsField value={value} onChange={(value:string[])=>onChange(field.key,value)} personaId={draft.settings.personaId} conversationId={draft.settings.conversationId||draft.settings.reportConversationId} source={(field.outputSourceField?field.outputSources?.[String(draft.settings[field.outputSourceField])]:undefined)??field.outputSource} bubble={field.legacyBubble??Boolean(draft.settings.bubble)}/>;
  if (field.kind === 'model' || field.kind === 'executor')
    return (
      <ModelChoice
        label={field.label}
        value={String(value ?? '')}
        executor={field.kind === 'executor'}
        taskId={field.inferenceTask}
        inheritLabel={field.modelFallback === 'main' ? '使用主会话模型' : undefined}
        mainOnly={field.modelFallback === 'main'}
        inheritValue={profileId}
        showInheritedModel
        personaId={String(draft.settings.personaId ?? '') || undefined}
        onChange={(next) => onChange(field.key, next || undefined)}
      />
    );
  if (field.kind === 'reasoning') {
    const explicit = field.modelField ? draft.settings[field.modelField] : undefined;
    const selected = field.modelFallback === 'main'
      ? taskModelChoice(typeof explicit === 'string' ? explicit : undefined, profileId).profileId
      : String(draft.settings.profileId ?? draft.settings.visionProfileId ?? profileId ?? '') || undefined;
    return (
      <ReasoningSelect
        label={field.label}
        value={String(value ?? 'inherit')}
        inheritLabel={field.modelFallback === 'main' ? '使用模型默认' : undefined}
        profileId={selected}
        taskId={field.modelFallback === 'main' && !selected ? undefined : field.inferenceTask}
        personaId={String(draft.settings.personaId ?? '') || undefined}
        onChange={(next) => onChange(field.key, next)}
      />
    );
  }
  if (field.kind === 'records') {
    const rows = Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
    return (
      <fieldset className="automation-options">
        <legend>{label}</legend>
        {field.description && <p className="muted">{t(field.description)}</p>}
        {rows.map((row, index) => {
          const key = String(row.id ?? index);
          const body = (
          <>
            {(field.rowFields ?? []).map((column) => (
              <TaskField
                key={column.key}
                field={column}
                profileId={profileId}
                plugins={plugins}
                draft={{ ...draft, settings: row }}
                onChange={(key, value) =>
                  onChange(
                    field.key,
                    rows.map((old, i) => (i === index ? { ...old, [key]: value } : old)),
                  )
                }
              />
            ))}
            <Button
              secondary
              onClick={() => {
                if (openRow === index) setOpenRow(undefined);
                else if (openRow !== undefined && openRow > index) setOpenRow(openRow - 1);
                onChange(
                  field.key,
                  rows.filter((_, i) => i !== index),
                );
              }}
            >
              {t('移除')}
            </Button>
          </>
          );
          if (!field.rowTitleKey) return <div className="card" key={key}>{body}</div>;
          return (
            <details className="card record-settings-row" key={key} open={openRow === index}>
              <summary onClick={(event) => {
                event.preventDefault();
                setOpenRow(openRow === index ? undefined : index);
              }}>
                {String(row[field.rowTitleKey] ?? '').trim() || t('未命名规则')}
              </summary>
              <div className="record-settings-fields">{body}</div>
            </details>
          );
        })}
        <Button
          secondary
          disabled={field.max !== undefined && rows.length >= field.max}
          onClick={() => {
            if (field.rowTitleKey) setOpenRow(rows.length);
            onChange(field.key, [...rows, {
              id: crypto.randomUUID(), ...(field.rowDefaults ?? { enabled: true }),
            }]);
          }}
        >
          {field.addLabel ? t(field.addLabel) : t('添加条目')}
        </Button>
      </fieldset>
    );
  }
  if (field.kind === 'multi') {
    const selected = Array.isArray(value) ? value.map(String) : [];
    const choices = [
      ...options,
      ...selected
        .filter((v) => !options.some((o) => o.value === v))
        .map((v) => ({ value: v, label: v })),
    ];
    return (
      <fieldset className="automation-options">
        <legend>{label}</legend>
        {choices.map((choice) => (
          <label className="inline-toggle" key={choice.value}>
            <input
              type="checkbox"
              checked={selected.includes(choice.value)}
              onChange={(event) =>
                onChange(
                  field.key,
                  event.target.checked
                    ? [...selected, choice.value]
                    : selected.filter((v) => v !== choice.value),
                )
              }
            />
            {optionLabel(choice)}
          </label>
        ))}
        {!choices.length && <small>{t('没有可选项')}</small>}
      </fieldset>
    );
  }
  const text = typeof value === 'string' || typeof value === 'number' ? value : '';
  return (
    <label className={field.kind === 'boolean' ? 'inline-toggle' : 'field'}>
      {field.kind === 'boolean' ? (
        <>
          <input
            type="checkbox"
            checked={value === true}
            onChange={(event) => onChange(field.key, event.target.checked)}
          />
          {label}
        </>
      ) : (
        <>
          <span>{label}</span>
          {field.kind === 'select' ? (
            <select
              aria-label={label}
              value={String(text)}
              onChange={(event) => onChange(field.key, event.target.value)}
            >
              {field.allowEmpty !== false && <option value="">{t('未选择')}</option>}
              {text && !options.some((o) => String(o.value) === String(text)) && (
                <option value={text}>{String(text)}</option>
              )}
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {optionLabel(o)}
                </option>
              ))}
            </select>
          ) : field.kind === 'textarea' || field.kind === 'json' ? (
            <textarea
              aria-label={label}
              rows={field.kind === 'json' ? 3 : 5}
              value={
                field.kind === 'json' && typeof value !== 'string'
                  ? JSON.stringify(value ?? {}, null, 2)
                  : text
              }
              onChange={(event) => onChange(field.key, event.target.value)}
            />
          ) : (
            <input
              aria-label={label}
              type={field.kind === 'number' ? 'number' : field.kind === 'datetime' ? 'datetime-local' : field.kind === 'time' ? 'time' : 'text'}
              min={field.min}
              max={field.max}
              value={text}
              onChange={(event) =>
                onChange(
                  field.key,
                  field.kind === 'number' && event.target.value !== ''
                    ? event.target.valueAsNumber
                    : event.target.value,
                )
              }
            />
          )}
        </>
      )}
      {field.description && <small>{t(field.description)}</small>}
    </label>
  );
}

// Optional native panels. Installed extensions use the catalog's statusPage.
const panels: Record<string, ComponentType<{ id: string; personaId?: string }>> = {
  'review.policies': lazy(async () => ({
    default: (await import('./review-history.tsx')).ReviewHistory,
  })),
};

export function AutomationView({
  act,
  openTask,
  only,
  compact = false,
  personaId,
  configureRole,
  roleTasks = [],
  focusId,
  detailOnly = false,
}: {
  act: (work: () => Promise<unknown>, message?: string) => Promise<unknown>;
  openTask: (page: string, type: string, id: string, mode?: 'status' | 'edit') => void;
  only?: string;
  compact?: boolean;
  personaId?: string;
  configureRole?: (taskId?: string) => void;
  roleTasks?: { id: string; type: string }[];
  focusId?: string;
  detailOnly?: boolean;
}) {
  const { catalog,load,error:catalogError } = useTaskCatalog(only);
  const [draft, setDraft] = useState<Draft>();
  const [activity, setActivity] = useState<Activity>();
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState('');
  useEffect(() => {
    if (focusId && only) setActivity({ type: only, id: focusId });
  }, [focusId, only]);
  const confirm = useConfirm();
  const type = catalog.types.find((entry) => entry.id === draft?.type);
  const saved = type?.items.find((item) => item.id === draft?.id);
  const activityType = catalog.types.find((entry) => entry.id === activity?.type);
  const Panel = activityType && panels[activityType.id];
  const activityItem = activityType?.items.find((item) => item.id === activity?.id);
  const baseline = useRef<Record<string, unknown> | undefined>(undefined);
  useUnsavedChanges(Boolean(draft && !sameData(draft.settings, baseline.current)), '自动化任务');
  const editTask = (entry: AutomationType, item?: AutomationItem) => {
    if (item && configureRole) return configureRole(item.id);
    if (entry.scope === 'character' || item?.personaId || item?.settings?.personaId) return;
    if (entry.page) {
      openTask(entry.page, entry.id, item?.id ?? 'new', 'edit');
      return;
    }
    return requestNavigation(() => {
      setActivity(undefined);
      setCreating(false);
      const settings = item?.settings ?? { ...entry.defaults, name: t(entry.name), enabled: false };
      baseline.current = settings;
      setDraft({ type: entry.id, id: item?.id ?? crypto.randomUUID(), settings });
    });
  };
  const showActivity = (entry: AutomationType, item: AutomationItem) => {
    return requestNavigation(() => {
      setDraft(undefined);
      setCreating(false);
      setActivity({ type: entry.id, id: item.id });
    });
  };
  useEffect(() => {
    const target = sessionStorage.getItem('echo.automation.open');
    if (!target) return;
    const { type: typeId, id, mode = 'edit' } = JSON.parse(target);
    const entry = catalog.types.find((entry) => entry.id === typeId);
    if (!entry || entry.page || (only && only !== entry.id)) return;
    const item = entry.items.find((item) => item.id === id);
    if (mode === 'status' && item) {
      sessionStorage.removeItem('echo.automation.open');
      if (entry.statusPage && entry.statusPage !== 'automation')
        openTask(entry.statusPage, entry.id, item.id, 'status');
      else {
        setDraft(undefined);
        setActivity({ type: entry.id, id: item.id });
      }
    } else if (item || id === 'new') {
      sessionStorage.removeItem('echo.automation.open');
      editTask(entry, item);
    }
  }, [catalog, only]);
  const change = (key: string, value: unknown) =>
    setDraft((current) => {
      if (!current) return current;
      const settings = { ...current.settings, [key]: value };
      for (const field of type?.fields ?? [])
        if (field.filterBy === key) settings[field.key] = field.kind === 'multi' ? [] : '';
      return { ...current, settings };
    });
  const types = catalog.types
    .filter((entry) => !only || entry.id === only)
    .filter((entry) => !personaId || entry.scope === 'character')
    .map((entry) => ({
      ...entry,
      items: personaId
        ? entry.items.filter(
            (item) =>
              (item.personaId ?? item.settings?.personaId) === personaId ||
              roleTasks.some((task) => task.type === entry.id && task.id === item.id),
          )
        : entry.items,
    }));
  const list = types.filter((entry) => !filter || entry.id === filter);
  const creatable = types.filter((entry) => entry.scope !== 'character');
  return (
    <div className="automation-workspace">
      {catalogError && <p role="alert">{catalogError}</p>}
      {!detailOnly && (
        <div className="page-title page-title-actions">
          <h1>{t(only ? (types[0]?.name ?? '自动化任务') : '自动化任务')}</h1>
          {!configureRole && !!creatable.length && (
            <Button
              onClick={() =>
                creatable.length === 1 ? editTask(creatable[0]) : setCreating(!creating)
              }
            >
              {t('新建任务')}
            </Button>
          )}
        </div>
      )}
      {creating && (
        <div className="card">
          <h2>{t('选择任务类型')}</h2>
          <div className="row wrap">
            {creatable.map((entry) => (
              <Button key={entry.id} secondary onClick={() => editTask(entry)}>
                {t(entry.name)}
              </Button>
            ))}
          </div>
        </div>
      )}
      {activityType && activityItem && (
        <section className="card automation-status">
          <div className="row between">
            <div>
              {!detailOnly&&<h2>{t('运行情况')}</h2>}
              <p>
                {!detailOnly && <strong>{boardTitle({name:activityItem.name,item:activityItem},t)}</strong>}
                <span className="muted">
                  {!detailOnly && ' · '}
                  {t(activityType.name)}
                  {activityItem.subject ? ' · ' + activityItem.subject : ''}
                </span>
              </p>
            </div>
            {activityItem.lastFailedExecutionAt && !activityItem.waitingForUser && activityItem.state!=='running' && <strong className="warning">{t('最近一次执行失败')} · <AppTime at={activityItem.lastFailedExecutionAt}/></strong>}
            <span className={'state-pill ' + (activityItem.state === 'running' ? 'on' : '')}>
              {t(hasNextRun(activityItem)&&automationProgress(activityItem).state==='waiting'?'已安排':automationProgress(activityItem).label)}
            </span>
          </div>
          <details className="board-log"><summary>{t('执行设置')}</summary><TaskModelPreview fields={activityType.fields} settings={activityItem.settings ?? {}}
            personaId={activityItem.personaId ?? personaId ?? activityItem.settings?.personaId as string | undefined} /></details>
          {Panel ? <Suspense fallback={null}>
            <Panel key={activityType.id+':'+activityItem.id} id={activityItem.id} personaId={personaId??activityItem.personaId}/>
          </Suspense> : activityType.failuresOperation && <TaskCheckpoints key={activityType.id + ':' + activityItem.id}
            owner={activityType.owner} operation={activityType.failuresOperation} taskId={activityItem.id}
            personaId={personaId ?? activityItem.personaId}/>}
          <TaskHistory {...{act}} personaId={personaId ?? activityItem.personaId ?? activityItem.settings?.personaId as string | undefined} type={activityType.id} id={activityItem.id}/>
          <dl className="automation-status-grid">

            <div>
              <dt>{t('最近执行')}</dt>
              <dd>
                {activityItem.lastAt
                  ? <AppTime at={activityItem.lastAt}/>
                  : t('暂无记录')}
              </dd>
            </div>
            <div>
              <dt>{t('下次执行')}</dt>
              <dd>
                {!activityItem.enabled?t('已暂停'):activityItem.launchIssue||activityItem.state==='unavailable'||activityItem.suspendedByCharacter||activityItem.needsReconciliation?t(automationProgress(activityItem).label):hasNextRun(activityItem)
                  ? <AppTime at={activityItem.nextAt}/>
                  : t('未安排')}
              </dd>
            </div>
          </dl>
          <div className="row wrap">
            {activityType.statusPage && activityType.statusPage !== 'automation' && <Button secondary onClick={() => openTask(activityType.statusPage!,activityType.id,activityItem.id,'status')}>{t('运行详情')}</Button>}
            {activityType.canRun && !activityItem.launchIssue && !activityItem.waitingForUser && activityItem.state!=='running' && !activityItem.needsReconciliation && !activityItem.unfinishedCount && (
              <Button
                secondary
                onClick={() =>
                  act(async () => {
                    await rpc('automation.run', {
                      type: activityType.id,
                      id: activityItem.id,
                      requestId: crypto.randomUUID(),
                    });
                    await load();
                  })
                }
              >
                {t(activityItem.enabled?'运行一次':'仅运行这一次')}
              </Button>
            )}
            {activityType.scope !== 'character' &&
              !activityItem.personaId &&
              !activityItem.settings?.personaId && (
                <Button onClick={() => editTask(activityType, activityItem)}>
                  {t('编辑任务')}
                </Button>
              )}
            {!detailOnly&&<Button secondary onClick={() => requestNavigation(() => setActivity(undefined))}>
              {t('返回任务列表')}
            </Button>}
          </div>
        </section>
      )}
      {!only && !compact && !personaId && !!catalog.sources?.length && (
        <details className="card">
          <summary>{t('已登记的触发来源')}</summary>
          <div className="row wrap">
            {catalog.sources.map((source) => (
              <span className="state-pill" key={source.id}>
                {t(source.label)}
              </span>
            ))}
          </div>
        </details>
      )}
      {catalog.unavailable.length > 0 && (
        <p className="warning">
          {t('无法读取任务类型')} · {catalog.unavailable.map((name) => t(name)).join(' · ')}
        </p>
      )}
      {!only && types.length > 1 && (
        <div className="row toolbar">
          <select
            aria-label={t('任务类型')}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          >
            <option value="">{t('全部任务')}</option>
            {types.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {t(entry.name)}
              </option>
            ))}
          </select>
        </div>
      )}
      {draft && type && (
        <section className="card automation-editor">
          <h2>{t(type.name)}</h2>
          <label className="field">
            <span>{t('任务名称')}</span>
            <input
              value={saved?.display&&draft.settings.name===saved.name?boardTitle({name:saved.name,item:saved},t):String(draft.settings.name ?? '')}
              onChange={(event) => change('name', event.target.value)}
            />
          </label>
          <label className="inline-toggle">
            <input
              type="checkbox"
              checked={draft.settings.enabled === true}
              onChange={(event) => change('enabled', event.target.checked)}
            />
            {t('启用任务')}
          </label>
          <TaskFieldGroups settings={draft.settings} fields={type.fields} render={field => (
            <TaskField key={draft.id + ':' + field.key} {...{ field, draft }} onChange={change} />
          )} />
          <div className="row wrap">
            <Button
              onClick={() =>
                act(async () => {
                  const settings = { ...draft.settings };
                  for (const field of type.fields)
                    if (field.kind === 'json' && typeof settings[field.key] === 'string')
                      settings[field.key] = JSON.parse(settings[field.key] as string);
                  await rpc('automation.save', { type: draft.type, id: draft.id, settings });
                  const updated = await load();
                  const item = updated?.types
                    .find((entry) => entry.id === draft.type)
                    ?.items.find((item) => item.id === draft.id);
                  baseline.current = item?.settings ?? settings;
                  setDraft({ ...draft, settings: baseline.current });
                }, t('任务已保存'))
              }
            >
              {t('保存任务')}
            </Button>
            {saved && type.canRun && (
              <Button
                secondary
                onClick={() =>
                  act(async () => {
                    await rpc('automation.run', {
                      type: draft.type,
                      id: draft.id,
                      requestId: crypto.randomUUID(),
                    });
                    await load();
                  }, t('任务已发起'))
                }
              >
                {t('运行一次')}
              </Button>
            )}
            {saved && type.canRemove && (
              <Button
                secondary
                onClick={async () => {
                  if (
                    !(await confirm({
                      title: t('移除任务'),
                      description: t('已有运行记录会保留。'),
                      confirmLabel: t('移除任务'),
                      danger: true,
                    }))
                  )
                    return;
                  await act(async () => {
                    await rpc('automation.remove', { type: draft.type, id: draft.id });
                    setDraft(undefined);
                    await load();
                  }, t('任务已移除'));
                }}
              >
                {t('移除任务')}
              </Button>
            )}
            <Button secondary onClick={() => requestNavigation(() => setDraft(undefined))}>
              {t('关闭')}
            </Button>
          </div>
        </section>
      )}
      {!detailOnly &&
        (list.some((entry) => entry.items.length) ? (
          <div className="automation-list">
            {list.flatMap((entry) =>
              entry.items.map((item) => (
                <div key={entry.id + ':' + item.id} className="card automation-item">
                  <button
                    className="automation-item-open"
                    aria-pressed={activity?.id === item.id && activity.type === entry.id}
                    onClick={() => showActivity(entry, item)}
                  >
                    <span>
                      <strong>{boardTitle({name:item.name,item},t)}</strong>
                      {item.lastFailedExecutionAt && !item.waitingForUser && item.state!=='running' && <small className="warning">{t('最近一次执行失败')} · <AppTime at={item.lastFailedExecutionAt}/></small>}
                      <small>
                        {t(entry.name)}
                        {item.subject ? ' · ' + item.subject : ''}
                      </small>
                    </span>
                    <span className={'state-pill ' + (item.state === 'running' ? 'on' : '')}>
                      {t(automationProgress(item).label)}
                    </span>
                    <small>
                      {hasNextRun(item)
                        ? <>{t('下次执行')} <AppTime at={item.nextAt}/></>
                        : item.lastAt
                          ? <>{t('最近执行')} <AppTime at={item.lastAt}/></>
                          : ''}
                    </small>
                  </button>
                  {entry.scope !== 'character' && !item.personaId && !item.settings?.personaId && (
                    <Button secondary onClick={() => editTask(entry, item)}>
                      {t('编辑')}
                    </Button>
                  )}
                </div>
              )),
            )}
          </div>
        ) : (
          !compact && <EmptyState title={t('还没有自动化任务')} />
        ))}
      {!personaId&&!activity&&<OutputHistory {...{act}}/>}
    </div>
  );
}
