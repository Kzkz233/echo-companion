import type { Store } from '../../packages/kernel/store.ts';
import type { DelegatedTask } from './index.ts';

type WorkerChoice = {
  selectionMode?: string;
  fixedProfileId?: string;
  allowedProfileIds?: string[];
};

// A candidate constrains future choices, but is not itself an assignment.
export function splitWorkerChoices(value: WorkerChoice) {
  const { allowedProfileIds = [], fixedProfileId, ...others } = value;
  const pinned = value.selectionMode === 'fixed' ? fixedProfileId : undefined;
  return {
    required: { ...others, fixedProfileId: pinned },
    candidates: new Set(
      [...allowedProfileIds, fixedProfileId].filter((id): id is string => !!id && id !== pinned),
    ),
  };
}

export function removeWorkerChoice(store: Store, personaId: string, profileId: string) {
  const policy = store.document<WorkerChoice>('character-settings.delegation', personaId)!;
  store.put('character-settings.delegation', personaId, {
    ...policy,
    ...(policy.allowedProfileIds && {
      allowedProfileIds: policy.allowedProfileIds.filter((id) => id !== profileId),
    }),
    ...(policy.fixedProfileId === profileId && { fixedProfileId: '' }),
  });
  const role = store.document<{ revision: number }>('characters', personaId);
  if (role) store.put('characters', personaId, { ...role, revision: role.revision + 1 });
}

// Include queued work with no session binding yet. Never project prompts into settings.
export function delegatedModels(store: Store) {
  const rows = store.db
    .prepare(
      `SELECT json_extract(data,'$.workerConversationId') AS worker,
    json_extract(data,'$.personaId') AS personaId, json_extract(data,'$.profileId') AS profileId,
    json_extract(data,'$.lifetime') AS lifetime, json_extract(data,'$.lifecycle') AS lifecycle,
    json_extract(data,'$.acceptanceStatus') AS acceptanceStatus, json_extract(data,'$.state') AS state
    FROM documents WHERE namespace='delegated-tasks'`,
    )
    .all() as Array<
    Pick<
      DelegatedTask,
      'personaId' | 'profileId' | 'lifetime' | 'lifecycle' | 'acceptanceStatus' | 'state'
    > & { worker: string }
  >;
  return new Map(
    rows.map((row) => [
      row.worker,
      {
        ...row,
        required:
          !['completed', 'cancelled', 'failed'].includes(row.state) ||
          (row.lifecycle !== 'ended' &&
            (row.lifetime === 'continuous' ||
              (row.state === 'completed' && row.acceptanceStatus !== 'accepted'))),
      },
    ]),
  );
}
