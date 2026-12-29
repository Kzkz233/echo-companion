import { invariant, type Profile, type GenerateRequest } from '../contracts/index.ts';
import type { HostInteraction, HostAnswer } from '../contracts/interaction.ts';
import { reasoningLevel, type ModelListing } from '../contracts/reasoning.ts';

type Option = { value: string; name?: string; options?: Option[] };
type Selector = { category?: string; id: string; currentValue?: string; options?: Option[] };
const flatten = (list: Option[] = []): Option[] =>
  list.flatMap((o) => (o.options ? flatten(o.options) : typeof o.value === 'string' ? [o] : []));
const select = (s: any, key: string): Selector | undefined =>
  s?.configOptions?.find((o: Selector) => o.category === key || o.id === key);
const effort = (s: any) => select(s, 'thought_level') ?? select(s, 'reasoning_effort');
const model = (s: any) => select(s, 'model');
const level = (s: string) => (s === 'none' ? 'off' : s);
export function listings(s: any, port: AcpPreset, p: Profile): ModelListing[] {
  const e = effort(s);
  const levels = flatten(e?.options)
    .map((v) => reasoningLevel.safeParse(level(v.value)))
    .flatMap((v) => (v.success ? [v.data] : []));
  const rows = flatten(model(s)?.options);
  if (!rows.length)
    for (const v of s.models?.availableModels ?? []) rows.push({ value: v.modelId, name: v.name });
  const entries: ModelListing[] = rows.flatMap((o) => {
    const id = port.modelId?.(o.value, p) ?? o.value;
    return id
      ? [
          {
            id,
            label: o.name || id,
            ...(levels.length && o.value === model(s)?.currentValue
              ? { reasoning: { source: 'host' as const, levels } }
              : {}),
          },
        ]
      : [];
  });
  if (p.model === 'default' && !entries.some(m => m.id === 'default')) {
    const current = entries.find(m => m.id === model(s)?.currentValue);
    if (current?.reasoning) entries.push({ ...current, id: 'default' });
  }
  return entries;
}
export type AcpPreset = {
  kind: string;
  nativeSandbox?: boolean;
  launch: (
    p: Profile,
    workspace: string,
    session?: string,
    permissions?: GenerateRequest['permissions'],
  ) => Promise<{
    command: string;
    args: string[];
    env?: NodeJS.ProcessEnv;
    ready?: () => Promise<void>;
    cleanup?: () => Promise<void>;
  }>;
  modelId?: (value: string, profile: Profile) => string;
  legacy?: (session: string) => string | undefined;
};
export async function configure(
  session: any,
  id: string,
  p: Profile,
  override: string | undefined,
  port: AcpPreset,
  call: (method: string, params: any) => Promise<any>,
) {
  let state = session;
  const set = async (sel: Selector, value: string) => {
    if (sel.currentValue === value) return;
    const result = await call('session/set_config_option', {
      sessionId: id,
      configId: sel.id,
      value,
    });
    invariant(
      Array.isArray(result?.configOptions) &&
        result.configOptions.find((item: Selector) => item.id === sel.id)?.currentValue === value,
      'acp_selection',
      '工作端未确认所选配置，未提交任务。',
    );
    state = result;
  };
  if (p.model && p.model !== 'default') {
    const sel = model(state);
    if (sel) {
      const candidate = flatten(sel.options).find(
        (o) => (port.modelId?.(o.value, p) ?? o.value) === p.model,
      );
      invariant(candidate, 'acp_model', '工作端没有提供所选模型，请刷新工作端模型列表。');
      await set(sel, candidate.value);
    } else {
      invariant(
        session.models?.availableModels?.some((v: any) => v.modelId === p.model),
        'acp_model',
        '工作端不支持此模型，请选择工作端默认模型。',
      );
      await call('session/set_model', { sessionId: id, modelId: p.model });
    }
  }
  const requested = override && override !== 'inherit' ? override : p.reasoning;
  if (requested !== 'inherit') {
    const sel = effort(state),
      found = flatten(sel?.options).find((o) => level(o.value) === requested);
    invariant(
      sel && found,
      'acp_reasoning',
      '工作端未提供该思考强度，请使用默认值或选择受支持的档位。',
    );
    await set(sel, found.value);
  }
  const actual = model(state)?.currentValue;
  return {
    model: actual ? port.modelId?.(actual, p) || actual : p.model,
    effort: effort(state)?.currentValue,
    requested,
  };
}

// Only form fields that the Echo question UI can round-trip are accepted.
export async function form(v: any, name: string, ask: (i: HostInteraction) => Promise<HostAnswer>) {
  const schema = v.requestedSchema;
  if ((v.mode && v.mode !== 'form') || schema?.type !== 'object' || !schema.properties)
    return { action: 'decline' };
  const fields = Object.entries<any>(schema.properties);
  if (!fields.length || fields.length > 8) return { action: 'decline' };
  const questions = [];
  for (const [id, s] of fields) {
    if (
      !s ||
      s.type !== 'string' ||
      s.format ||
      s.pattern ||
      !id ||
      id.length > 160 ||
      ['__proto__', 'constructor', 'prototype'].includes(id)
    )
      return { action: 'decline' };
    const choices = s.enum ?? s.oneOf?.map((item: any) => item.const) ?? [];
    if (
      !Array.isArray(choices) ||
      choices.length > 12 ||
      choices.some((x) => typeof x !== 'string' || !x || x.length > 1200)
    )
      return { action: 'decline' };
    questions.push({
      id,
      text: (name + ' · ' + (s.title || id)).slice(0, 1200),
      detail: [v.message, s.description].filter(Boolean).join('\n').slice(0, 32000),
      options: choices.map((label: string, i: number) => ({
        label,
        description: s.oneOf?.[i]?.title ?? s.enumNames?.[i],
      })),
      custom: !choices.length,
    });
  }
  const result = await ask({ kind: 'questions', questions });
  if (result.decision !== 'answer')
    return { action: result.decision === 'deny' ? 'decline' : 'cancel' };
  const content: Record<string, string> = Object.create(null);
  for (const q of questions) {
    const answer = result.answers.find((a) => a.id === q.id),
      value = answer?.custom ?? answer?.selected[0];
    if (value === undefined && !schema.required?.includes(q.id)) continue;
    if (
      !value ||
      (!q.custom && !q.options.some((a: any) => a.label === value)) ||
      value.length > (schema.properties[q.id].maxLength ?? 4000) ||
      value.length < (schema.properties[q.id].minLength ?? 0)
    )
      return { action: 'cancel' };
    content[q.id] = value;
  }
  return { action: 'accept', content };
}
