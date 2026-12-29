import { useEffect, useState } from 'react';
import { rpc } from './client.ts';
import { t } from './i18n.ts';
import { Button, useUnsavedChanges } from './ui.tsx';
import { ModelChoice } from './model-choice.tsx';

export function PluginInferenceRoutes({ pluginId, surface, data, act }: any) {
  const tasks = data.inference.tasks.filter(
    (task: any) =>
      task.scope !== 'character' &&
      (surface
        ? task.settingsSurface === surface
        : (task.settingsOwner ?? task.owner) === pluginId) &&
      (!task.visibleWhen ||
        Boolean(task.visibleWhen.negate) !==
          (data.pluginSettings[task.owner]?.[task.visibleWhen.key] === task.visibleWhen.value)),
  );
  const [edits, edit] = useState<Record<string, string>>({});
  useEffect(() => edit({}), [pluginId, surface]);
  const routes = { ...data.routes, ...edits };
  const changes = Object.fromEntries(
    tasks
      .filter(
        (task: any) =>
          Object.hasOwn(edits, task.id) && edits[task.id] !== (data.routes?.[task.id] ?? ''),
      )
      .map((task: any) => [task.id, edits[task.id] || null]),
  );
  const dirty = Object.keys(changes).length > 0;
  useUnsavedChanges(dirty, '模型选择');
  if (!tasks.length) return null;

  return (
    <details
      className="plugin-inference-routes advanced-settings"
      open={surface ? undefined : true}
    >
      <summary>{t(surface ? '转录与检索模型' : '使用的模型')}</summary>
      {tasks.map((task: any) => (
        <ModelChoice
          key={task.id}
          data={data}
          taskId={task.id}
          label={task.label}
          inheritLabel="未启用"
          value={routes[task.id] ?? ''}
          onChange={(value) => edit((previous) => ({ ...previous, [task.id]: value }))}
        />
      ))}
      <div className="form-actions">
        <Button
          disabled={!dirty}
          onClick={() =>
            act(async () => {
              await rpc('routes.save', changes);
              edit({});
            }, t('模型选择已保存'))
          }
        >
          {t('保存模型选择')}
        </Button>
      </div>
    </details>
  );
}
