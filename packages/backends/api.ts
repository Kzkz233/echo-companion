import {
  EchoError,
  invariant,
  type Backend,
  type GenerateRequest,
  type GenerateResult,
  type Profile,
} from '../contracts/index.ts';
import { readModelListing } from './model-metadata.ts';
import { endpoint, modelApiKey, modelListRequest, modelProtocol, outputTokensField, thinking } from './protocol.ts';
import { protocolTranscript } from './transcript.ts';
import { materializeMessage } from '../contracts/message-context.ts';
import { ModelStepRetry, retryModelStream } from './model-retry.ts';
import { reasoningReplayIssue, reasoningReplayRejected, responsesReplayMaterial } from './responses-replay.ts';
export { endpoint, thinking } from './protocol.ts';

export type SecretResolver = (reference: string) => Promise<string | undefined>;
export class ApiBackend implements Backend {
  kind = 'api' as const;
  constructor(
    readonly secrets: SecretResolver,
    readonly fetcher: typeof fetch = fetch,
  ) {}
  async listModels(profile: Profile) {
    const key = await this.secrets(profile.apiKeyRef);
    const { url, headers } = modelListRequest(profile, key);
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method: 'GET', redirect: 'error', headers,
        signal: AbortSignal.timeout(profile.timeoutMs),
      });
    } catch (error) {
      const code = (error as any)?.cause?.code;
      const detail = typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : '';
      throw new EchoError('provider_transport', '无法连接模型目录。请检查网络或服务状态。' + detail);
    }
    invariant(
      response.ok,
      'provider_http_' + response.status,
      `模型目录返回 HTTP ${response.status}。`,
    );
    const body: any = await response.json();
    invariant(Array.isArray(body?.data), 'provider_format', '模型目录格式无效。');
    return readModelListing(body.data);
  }
  async checkConnection(profile: Profile) {
    const models = await this.listModels(profile);
    return { ok: true, kind: 'api', verified: 'upstream', modelCount: models.length, models };
  }
  async checkGeneration(profile: Profile, signal: AbortSignal, mode: 'chat'|'image'|'text' = 'chat') {
    const { model, streams, reasoning, onPayload } = await modelProtocol(profile);
    const apiKey = modelApiKey(profile, await this.secrets(profile.apiKeyRef));
    invariant(apiKey, 'missing_credential', '请先保存此连接的 API Key。');
    const { normalizeContext } = await import('@earendil-works/pi-ai');
    type Message = import('@earendil-works/pi-ai').Message;
    type Tool = import('@earendil-works/pi-ai').Tool;
    const tool: Tool = {
      name: 'echo_connection_test', description: 'Returns a fixed connection-test string without accessing any data.',
      parameters: { type: 'object', properties: {}, additionalProperties: false } as Tool['parameters'],
    };
    const messages: Message[] = [{ role: 'user', timestamp: Date.now(),
      content: 'Call echo_connection_test once and then reply with its result as plain text.' }];
    const fields = new Set<string>();
    let sent = false, accepted = false;
    const run = async (turns: Message[], tools?: Tool[]) => {
      let status = 0;
      const stream = streams.streamSimple(model, normalizeContext({ messages: turns, tools }), {
        apiKey, reasoning, onPayload, maxTokens: Math.min(profile.maxOutputTokens, 1024), maxRetries: 0, cacheRetention: 'none',
        signal: AbortSignal.any([signal, AbortSignal.timeout(Math.min(30000, profile.timeoutMs))]),
        fetch: async (input, init) => {
          if (typeof init?.body === 'string') {
            const body = JSON.parse(init.body);
            sent = true;
            for (const key of ['reasoning_effort', 'enable_thinking', 'reasoning', 'thinking']) {
              if (body[key] !== undefined) fields.add(key);
            }
            if (body.output_config?.effort !== undefined) fields.add('output_config.effort');
            if (body.chat_template_kwargs?.enable_thinking !== undefined) fields.add('chat_template_kwargs.enable_thinking');
          }
          const response = await this.fetcher(input, { ...init, redirect: 'error' });
          status = response.status;
          return response;
        },
      });
      let textStreamed = false;
      for await (const event of stream)
        if (event.type === 'text_delta' && event.delta.trim()) textStreamed = true;
      const result = await stream.result();
      if (reasoningReplayRejected(result.errorMessage ?? '')) throw new EchoError('provider_reasoning_replay', reasoningReplayIssue);
      if (status >= 400) throw new EchoError('provider_http_' + status, `模型接口返回 HTTP ${status}。`);
      invariant(['stop', 'toolUse'].includes(result.stopReason), 'provider_probe_failed', '推理测试未收到完整回复。请检查 API 协议、凭据和模型。');
      accepted = true;
      return { result, textStreamed };
    };
    const result: { ok: boolean; verified: 'generation'; toolCall: boolean; continued: boolean; textReceived: boolean;
      note?: string; error?: string; image?: { ok: boolean; error?: string } } =
      { ok: false, verified: 'generation', toolCall: false, continued: false, textReceived: false };
    const diagnostic = (e: unknown) => e instanceof EchoError ? e.message : '推理测试未收到完整回复。请检查 API 协议、凭据和模型。';
    if(mode==='image') {
      invariant(profile.vision,'vision_required','请先启用图片输入。');
      result.ok = true;
    } else if(mode==='text') {
      const response=await run([{role:'user',timestamp:Date.now(),content:[{type:'text',text:'Respond with the word OK.'}]}]);
      result.ok = result.textReceived = response.result.content.some(p=>p.type==='text' && !!p.text.trim());
      if(!result.ok)result.error='测试没有收到正文。';
    } else try {
      const first = await run(messages, [tool]);
      result.textReceived = first.textStreamed;
      const call = first.result.content.find(part => part.type === 'toolCall' && part.name === tool.name);
      if (call?.type === 'toolCall') {
        result.toolCall = true;
        messages.push(first.result, { role: 'toolResult', toolName: tool.name, toolCallId: call.id,
          timestamp: Date.now(), isError: false, content: [{ type: 'text', text: 'ECHO_OK' }] });
        const second = await run(messages, [tool]);
        result.textReceived ||= second.textStreamed;
        invariant(second.textStreamed && second.result.stopReason === 'stop' &&
          second.result.content.some(part => part.type === 'text' && part.text.includes('ECHO_OK')),
          'provider_probe_failed', '推理测试未收到工具调用后的流式回复。');
        result.continued = true;
        if (profile.protocol === 'openai-responses' && responsesReplayMaterial(first.result) === 'summary')
          result.note = '工具测试已通过，但此连接只返回思考摘要，未验证完整思考数据的回传。';
      } else invariant(first.textStreamed, 'provider_probe_failed', '推理测试未收到流式正文。');
      result.ok = true;
    } catch (error) {
      signal.throwIfAborted();
      result.error = diagnostic(error);
    }
    if (profile.vision && mode!=='text') {
      try {
        const { makeVisionChallenge } = await import('./vision-probe.ts');
        const challenge = await makeVisionChallenge();
        const response = await run([{ role: 'user', timestamp: Date.now(), content: [
          { type: 'text', text: 'Name the three bands of color from left to right. Use only three English color names separated by spaces.' },
          { type: 'image', data: challenge.png, mimeType: 'image/png' },
        ] }]);
        const answer = response.result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(' ')
          .trim().toLowerCase().replace(/[,.;，。]+/g, ' ').trim().split(/\s+/).join(' ');
        result.image = answer === challenge.answer ? { ok: true } : { ok: false, error: '图像测试的回答与测试图不符。' };
      } catch (error) {
        signal.throwIfAborted();
        result.image = { ok: false, error: diagnostic(error) };
      }
      result.ok &&= result.image.ok;
    }
    return { ...result, reasoningRequest: { sent, fields: [...fields], accepted } };
  }
  async generate(request: GenerateRequest): Promise<GenerateResult> {
    request = { ...request, messages: request.messages.map(materializeMessage) };
    const { profile } = request;
    invariant(profile.model, 'missing_model', '请填写模型名称。');
    const key = await this.secrets(profile.apiKeyRef);
    if (profile.protocol !== 'openai-completions') return this.generateWithProtocol(request, key);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(profile.timeoutMs)]);
    const retry = new ModelStepRetry(signal, request.onItem, 1, request.modelRetryBudget);
    let published = false;
    for (;;) {
      try {
        return await this.generateCompletions({ ...request, signal, onDelta: delta => {
          if (delta) published = true;
          request.onDelta?.(delta);
        } }, key, retry);
      } catch (error) {
        if (published || !(error instanceof EchoError)) throw error;
        const network = ['provider_connection', 'provider_stream_lost', 'provider_truncated'].includes(error.code);
        if ((!network && !error.code.startsWith('provider_http_') && error.code !== 'provider_stream_transient') ||
            !await retry.again(network ? 'connection lost' : error.code === 'provider_stream_transient' ? 'server_busy' : error.code)) throw error;
      }
    }
  }
  private async generateCompletions(request: GenerateRequest, key: string | undefined, retry: ModelStepRetry): Promise<GenerateResult> {
    const { profile, signal } = request;
    const url = endpoint(profile, '/chat/completions');
    const messages = request.messages.map((m) => {
      const text = m.context === 'event' ? '<echo_application_event>\n' + m.text + '\n</echo_application_event>' : m.text;
      return {
      role: m.role === 'tool' || m.context === 'event' ? 'user' : m.role,
      content: m.images?.length
        ? [
            { type: 'text', text },
            ...m.images.map((i) => ({
              type: 'image_url',
              image_url: { url: `data:${i.mimeType};base64,${i.data}` },
            })),
          ]
        : text,
    }; });
    let response: Response;
    try {
      response = await retry.fetch(this.fetcher, url, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify({
          model: profile.model,
          messages,
          [outputTokensField(profile)]: profile.maxOutputTokens,
          stream: true,
          stream_options: { include_usage: true },
          ...thinking(profile, request.reasoning),
        }),
        signal,
      });
    } catch (e) {
      throw new EchoError(
        'provider_connection',
        '模型请求未取得完整回执。请检查连接后手动决定是否重试。',
        true,
      );
    }
    if (!response.ok) {
      let excerpt = '';
      const reader = response.body?.getReader();
      if (reader)
        try {
          while (excerpt.length < 8192) {
            const chunk = await reader.read();
            if (chunk.done) break;
            excerpt += Buffer.from(chunk.value).toString('utf8');
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      if (
        /content[_ -]?(?:filter|policy|moderation)|sensitive[_ -]?(?:content|words)|data_inspection_failed/i.test(
          excerpt.slice(0, 8192),
        )
      )
        throw new EchoError('provider_content_rejected', '提供方拒绝了本次内容。');
      if (/insufficient[_ -](?:quota|balance)|billing|quota exceeded|out of budget|available balance|usage limit reached|GoUsageLimitError|FreeUsageLimitError/i.test(excerpt))
        throw new EchoError('provider_quota', '模型服务配额或余额不足。');
      throw new EchoError(
        `provider_http_${response.status}`,
        `模型接口返回 HTTP ${response.status}。`,
      );
    }
    if (!(response.headers.get('content-type') ?? '').includes('text/event-stream')) {
      const raw = await response.text();
      invariant(raw.length < 16000000, 'provider_too_large', '模型响应超过限制。');
      let data: any;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new EchoError('provider_format', '模型没有返回有效 JSON。', true);
      }
      const text = data.choices?.[0]?.message?.content;
      invariant(data.choices?.[0]?.finish_reason !== 'length', 'provider_output_limit', '模型达到输出上限，结果未完成；请调整本任务的输出预算。');
      if (
        data.choices?.[0]?.message?.refusal ||
        data.choices?.[0]?.finish_reason === 'content_filter'
      )
        throw new EchoError('provider_content_rejected', '提供方拒绝了本次内容。');
      invariant(typeof text === 'string', 'provider_format', '模型响应缺少正文。');
      invariant(text.trim(), 'provider_empty', '模型没有返回正文。');
      request.onDelta?.(text);
      return { text, usage: data.usage };
    }
    invariant(response.body, 'provider_empty', '模型返回空响应。');
    const reader = response.body.getReader(),
      decoder = new TextDecoder();
    let buffer = '',
      text = '',
      usage: Record<string, number> | undefined,
      complete = false;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        invariant(
          buffer.length < 2000000 && text.length < 8000000,
          'provider_too_large',
          '模型流超过限制。',
        );
        let lineEnd: number;
        while ((lineEnd = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, lineEnd).trim();
          buffer = buffer.slice(lineEnd + 1);
          if (!line.startsWith('data:')) continue;
          const raw = line.slice(5).trim();
          if (raw === '[DONE]') {
            complete = true;
            continue;
          }
          let data: any;
          try {
            data = JSON.parse(raw);
          } catch {
            throw new EchoError('provider_format', '模型流中出现无效 JSON。', true);
          }
          if (data.error) {
            const transient = /^(?:upstream_error|server_error|overloaded_error|rate_limit_exceeded)$/.test(String(data.error.code ?? data.error.type));
            throw new EchoError(transient ? 'provider_stream_transient' : 'provider_stream_error', '模型流返回错误。', true);
          }
          invariant(data.choices?.[0]?.finish_reason !== 'length', 'provider_output_limit', '模型达到输出上限，结果未完成；请调整本任务的输出预算。');
          if (
            data.choices?.[0]?.delta?.refusal ||
            data.choices?.[0]?.finish_reason === 'content_filter'
          )
            throw new EchoError('provider_content_rejected', '提供方拒绝了本次内容。');
          const delta = data.choices?.[0]?.delta?.content;
          if (typeof delta === 'string') {
            text += delta;
            request.onDelta?.(delta);
          }
          if (data.choices?.[0]?.finish_reason) complete = true;
          if (data.usage) usage = data.usage;
        }
      }
      invariant(complete, 'provider_truncated', '模型流提前结束，未确认完整结果。');
      invariant(text.trim(), 'provider_empty', '模型没有返回正文。');
      return { text, usage };
    } catch (e) {
      if (e instanceof EchoError) {
        if (!['provider_output_limit','provider_empty','provider_content_rejected'].includes(e.code)) e.uncertain = true;
        throw e;
      }
      throw new EchoError('provider_stream_lost', '读取模型结果时连接中断。', true);
    } finally {
      reader.releaseLock();
    }
  }
  private async generateWithProtocol(request: GenerateRequest, key?: string): Promise<GenerateResult> {
    const { profile } = request;
    const { model, streams, reasoning, onPayload } = await modelProtocol(profile, request.reasoning);
    const apiKey = modelApiKey(profile, key);
    invariant(apiKey, 'missing_credential', '请先保存此连接的 API Key。');
    const { normalizeContext } = await import('@earendil-works/pi-ai');
    const context = protocolTranscript(normalizeContext({
      messages: request.messages.map((message) => {
        if (message.role === 'system')
          return { role: 'system', content: message.text, timestamp: Date.now(), echoContext: message.context };
        if (message.role === 'assistant')
          return {
            role: 'assistant', content: [{ type: 'text', text: message.text }],
            api: model.api, provider: model.provider, model: model.id,
            stopReason: 'stop', timestamp: Date.now(),
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          };
        return {
          role: 'user', timestamp: Date.now(),
          content: [{ type: 'text', text: message.text },
            ...(message.images ?? []).map((image) => ({ type: 'image' as const, ...image }))],
        };
      }),
    }), model.api);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(profile.timeoutMs)]);
    const retry = new ModelStepRetry(signal, request.onItem, 1, request.modelRetryBudget);
    const stream = retryModelStream(model, retry, () => streams.streamSimple(model, context, {
      apiKey, reasoning, onPayload, maxTokens: profile.maxOutputTokens, maxRetries: 0,
      signal,
      fetch: (input, init) => retry.fetch(this.fetcher, input, init),
    }));
    let chars = 0;
    for await (const event of stream)
      if (event.type === 'text_delta') {
        chars += event.delta.length;
        invariant(chars < 8000000, 'provider_too_large', '模型流超过限制。');
        request.onDelta?.(event.delta);
      }
    const result = await stream.result();
    if (result.stopReason === 'error' || result.stopReason === 'aborted') {
      if (reasoningReplayRejected(result.errorMessage ?? '')) throw new EchoError('provider_reasoning_replay', reasoningReplayIssue);
      if (/content[_ -]?(?:filter|policy|moderation)|\brefusal\b/i.test(result.errorMessage ?? ''))
        throw new EchoError('provider_content_rejected', '提供方拒绝了本次内容。');
      throw new EchoError('provider_stream_lost', '模型请求未取得完整回执。请检查连接后手动决定是否重试。', true);
    }
    invariant(result.stopReason !== 'length', 'provider_output_limit', '模型达到输出上限，结果未完成；请调整本任务的输出预算。');
    const text = result.content.filter((part) => part.type === 'text').map((part) => part.text).join('');
    invariant(text.trim(), 'provider_empty', '模型没有返回正文。');
    const usage = result.usage;
    return { text, usage: {
      prompt_tokens: usage.input + usage.cacheRead + usage.cacheWrite,
      completion_tokens: usage.output,
      total_tokens: usage.totalTokens,
      cached_tokens: usage.cacheRead,
    } };
  }
  async embed(profile: Profile, input: string[], signal: AbortSignal): Promise<number[][]> {
    const key = await this.secrets(profile.apiKeyRef);
    const response = await this.fetcher(endpoint(profile, '/embeddings'), {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({
        model: profile.model,
        input,
        ...(profile.embeddingDimensions ? { dimensions: profile.embeddingDimensions } : {}),
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(profile.timeoutMs)]),
    });
    invariant(response.ok, 'embedding_error', `向量接口 HTTP ${response.status}`);
    const result: any = await response.json();
    invariant(
      Array.isArray(result.data) && result.data.length === input.length,
      'embedding_format',
      '向量数量不匹配。',
    );
    invariant(
      new Set(result.data.map((d: any) => d.index)).size === input.length &&
        result.data.every(
          (d: any) => Number.isInteger(d.index) && d.index >= 0 && d.index < input.length,
        ),
      'embedding_format',
      '向量输入顺序无效。',
    );
    const vectors = result.data
      .sort((a: any, b: any) => a.index - b.index)
      .map((d: any) => d.embedding);
    invariant(
      vectors.every((v: any) => Array.isArray(v) && v.length > 0 && v.every(Number.isFinite)),
      'embedding_format',
      '向量格式无效。',
    );
    return vectors;
  }
}
