import { stringify } from 'yaml';
import { invariant, type Profile } from '../contracts/index.ts';
import type { ReasoningSupport } from '../contracts/reasoning.ts';
const deepseekOfficialBaseUrl = 'https://api.deepseek.com/anthropic';
const dshApiKeyEnv = 'ECHO_DSH_API_KEY';
const piAiProviderPackage = '@deepseek-ai/dsh-llm-pi-ai';

function dshEfforts(profile: Profile) {
  const support = profile.reasoningSupport;
  if (support) {
    if (support.levels.every((level) => level === 'off')) return false;
    return Object.fromEntries(support.levels.map((level) => [level,
      support.wireValues?.[level] ?? (level === 'off' ? null : level)]));
  }
  // A custom endpoint without metadata is manual, not evidence that it
  // supports every level. Declare just the explicitly configured choice.
  if (profile.reasoning === 'inherit') return undefined;
  const effort = dshReasoningEffort(profile.reasoning);
  return effort === 'off' ? false : { off: null, [effort]: effort };
}

export function dshProviderId(profile: Profile) {
  return profile.provider || 'deepseek-official';
}

export const serializeDshPatch = (entries:unknown[])=>stringify(entries);
export function dshPatchEntries(profile:Profile){
  const entries:any[]=[];
  const provider = dshProviderId(profile);
  if (provider !== 'deepseek-official') {
    const model = profile.model.trim();
    invariant(
      profile.endpoint.trim(),
      'dsh_provider_endpoint',
      '请为 DSH 自定义提供方填写 API Base URL。',
    );
    invariant(model, 'dsh_provider_model', '请先从模型列表选择或手动填写 DSH 模型 ID。');
    // Use a single provider route in the ACP profile.
    entries.push({ id: 'llm-pi-ai', disabled: true });
    entries.push({
      insert: [
        {
          id: 'echo-llm-pi-ai',
          name: piAiProviderPackage,
          config: {
            providers: {
              [provider]: {
                displayName: profile.name,
                apiKeyEnv: dshApiKeyEnv,
                api: profile.api,
                baseURL: profile.endpoint.trim().replace(/\/$/, ''),
                models: [
                  {
                    id: model,
                    name: model,
                    input: profile.vision ? ['text', 'image'] : ['text'],
                    // An input character budget is not the model's complete
                    // context window. Reserve room for output as well.
                    contextWindow: typeof profile.modelOptions.contextWindowTokens === 'number'
                      ? profile.modelOptions.contextWindowTokens
                      : Math.max(256000, Math.ceil(profile.contextChars / 4) + profile.maxOutputTokens),
                    maxTokens: profile.maxOutputTokens,
                    ...(dshEfforts(profile) === undefined ? {} : { reasoningEfforts: dshEfforts(profile) }),
                  },
                ],
              },
            },
          },
        },
      ],
    });
  }
  return entries;
}

export function dshReasoningEffort(value: string, support?: ReasoningSupport) {
  if (support?.levels.includes(value as any)) return value;
  if (support?.aliases?.[value]) return support.aliases[value];
  // Preserve explicit legacy choices only when no exact metadata is available.
  return ({ minimal: 'low', xhigh: 'high' } as Record<string, string>)[value] ?? value;
}
export function resolveDshBaseUrl(provider: string, configured?: string, inherited?: string) {
  const endpoint = configured?.trim() || inherited?.trim();
  if (provider !== 'deepseek-official') return endpoint;
  if (!endpoint) return deepseekOfficialBaseUrl;
  try {
    const url = new URL(endpoint);
    if (
      url.hostname.toLowerCase() === 'api.deepseek.com' &&
      ['', '/', '/v1', '/anthropic'].includes(url.pathname.replace(/\/+$/, '') || '/')
    ) {
      url.pathname = '/anthropic';
      return url.toString().replace(/\/$/, '');
    }
  } catch {
    return endpoint;
  }
  return endpoint;
}
