import type { Usage } from './model-key.tsx';
export type ModelArea = 'application' | 'plugins' | 'workers';
export function modelLocation(
  data: any,
  usage: Usage | undefined,
  connection: any,
  adapter: any,
  model?: any,
) {
  const owners = new Set<string>();
  const result = (area: ModelArea, shared = false) => ({ area, shared, owners: [...owners] });
  // Host sessions are never inference services, even when registered by a plugin.
  if (
    adapter?.workerOnly ||
    adapter?.family === 'harness' ||
    (!adapter && connection.deployment === 'harness')
  )
    return result('workers');
  const id = model?.id;
  const add = (owner?: string) => {
    if (owner && owner !== 'core') owners.add(owner);
  };
  if (!model)
    return result(
      (
        connection.purposes?.length
          ? !connection.purposes.includes('generation')
          : adapter && !adapter.generation?.length
      )
        ? 'plugins'
        : 'application',
    );
  const main = Object.values(data.inference.defaults ?? {}).some((d: any) => d.main === id);
  let app = main || data.routes?.['core.chat'] === id;
  const pluginIds = (data.plugins ?? []).map((p: any) => p.id as string);
  for (const task of data.inference.tasks ?? []) {
    if (
      data.routes?.[task.id] !== id &&
      !Object.values(data.inference.defaults ?? {}).some((r: any) => r.routes?.[task.id] === id)
    )
      continue;
    const owner = task.settingsOwner ?? task.owner;
    if (owner === 'core') app = true;
    else add(owner);
  }
  add(model.catalogOwner);
  for (const ref of usage?.models[id] ?? []) {
    if (ref.kind === 'task' || ref.kind === 'configuration') {
      const prefix = pluginIds.find((s: string) => ref.id.startsWith(s + '.'));
      if (prefix) add(prefix);
    }
  }
  const specialized = !model.generation?.enabled;
  if (!owners.size && specialized) add(adapter?.owner);
  // Generic text models stay with the app even if a plugin temporarily uses them.
  // A dedicated model used for main chat must remain accessible with the app default.
  const dedicated = specialized || (model.catalogOwner && model.catalogOwner !== 'core');
  if (app || !dedicated) return result('application', owners.size > 0);
  return result('plugins');
}
