import type { Application } from './application.ts';
import type { WorkSession } from '../../packages/kernel/work-sessions.ts';
import { delegatedModels, splitWorkerChoices } from '../../plugins/delegation/profile-links.ts';

// Current configuration and in-flight work own models. A settled session records what
// ran, not what must run next. Its binding can be released only when deleting a profile.
export function modelUsage(app: Application, ids: string[]) {
  const store = app.store,
    history = new Map<string, string[]>();
  const delegated = delegatedModels(store);
  const sessions = new Map(
    store.documents<WorkSession>('work-sessions').map((w) => [w.conversationId, w]),
  );
  const pending = new Set(store.unresolved().map((r) => r.conversationId));
  const result = new Map(
    ids.map((id) => [id, [] as { id: string; kind: string; label: string }[]]),
  );
  const roles = store.documents<{ id: string; mainConversationId: string }>('characters');
  const names = new Map(
    store.documents<{ id: string; name: string }>('personas').map((p) => [p.id, p.name]),
  );
  const main = new Map(roles.map((role) => [role.mainConversationId, role.id]));
  const worker = (profile: string, id: string, owner?: string) => {
    const rows = result.get(profile);
    if (rows && !rows.some((r) => r.kind === 'worker' && r.id === id))
      rows.push({ id, kind: 'worker', label: owner ? (names.get(owner) ?? '') : '' });
  };
  for (const [id, task] of delegated) if (task.required) worker(task.profileId, id, task.personaId);
  for (const [id, w] of sessions)
    if (w.profileId && ['running', 'unknown'].includes(w.state))
      worker(w.profileId, id, w.personaId);
  for (const conversation of store.conversations()) {
    const id = conversation.id,
      binding = store.binding(id);
    if (!binding || !result.has(binding.profileId)) continue;
    const profile = binding.profileId,
      role = main.get(id);
    if (conversation.kind === 'worker' && !role) {
      const w = sessions.get(id),
        task = delegated.get(id);
      if (
        binding.state === 'active' &&
        w &&
        !['running', 'unknown'].includes(w.state) &&
        (w.origin.type !== 'delegation' || (task && !task.required)) &&
        !pending.has(id) &&
        !app.router.isBusy(id) &&
        !store.queuedInput(id)
      ) {
        const retired = history.get(profile) ?? [];
        retired.push(id);
        history.set(profile, retired);
      } else worker(profile, id, conversation.personaId);
      continue;
    }
    result
      .get(profile)!
      .push({
        id,
        kind: role ? 'main' : 'conversation',
        label: role ? (names.get(role) ?? '') : '',
      });
  }
  function collect(
    value: unknown,
    direct: boolean,
    row: { id: string; label: string; kind: string },
  ) {
    const found = new Set<string>();
    function visit(v: unknown, allowed: boolean) {
      if (typeof v === 'string') {
        if (allowed && result.has(v)) found.add(v);
      } else if (Array.isArray(v)) {
        for (const part of v) visit(part, allowed);
      } else if (v && typeof v === 'object') {
        for (const [key, child] of Object.entries(v))
          visit(
            child,
            key==='routes' || /^(?:\w*ModelIds?|\w*ProfileIds?|modelIds?|profileIds?)$/.test(key) ||
              (allowed && typeof child==='string'),
          );
      }
    }
    visit(value, direct && row.id==='routes');
    for (const key of found) result.get(key)!.push(row);
  }
  const configurations = store.db
    .prepare(
      "SELECT key,value FROM kv WHERE key='routes' OR key LIKE '%.config' OR key LIKE '%.tasks' OR key LIKE '%.rules' OR value LIKE '%\"modelId\":%' OR value LIKE '%\"profileId\":%'",
    )
    .all() as { key: string; value: string }[];
  for (const row of configurations) {
    const direct = row.key === 'routes' || /\.(config|tasks|rules)$/.test(row.key);
    collect(JSON.parse(row.value), direct, { id: row.key, kind: 'configuration', label: row.key });
  }
  const settings = store.db
    .prepare(
      "SELECT namespace,id,data FROM documents WHERE namespace='characters' OR namespace LIKE 'character-settings.%' OR namespace='agent-automations'",
    )
    .all() as { namespace: string; id: string; data: string }[];
  for (const row of settings) {
    const value = JSON.parse(row.data);
    const task = row.namespace === 'agent-automations';
    if (row.namespace === 'character-settings.delegation') {
      const { required, candidates } = splitWorkerChoices(value);
      collect(required, true, { id: row.id, kind: 'delegation', label: names.get(row.id) ?? '' });
      for (const id of candidates)
        result.get(id)?.push({ id: row.id, kind: 'candidate', label: names.get(row.id) ?? '' });
      continue;
    }
    collect(value, !task, {
      id: row.namespace + ':' + row.id,
      kind: task ? 'automation' : 'character',
      label: task ? (value.name ?? '') : (names.get(row.id) ?? ''),
    });
  }
  return { references: result, history };
}
