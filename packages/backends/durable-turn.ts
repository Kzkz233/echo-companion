import { createHash } from 'node:crypto';
import { z } from 'zod';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import {
  Harness,
  MemoryStorage,
  DEFAULT_RETRY_POLICY,
  GenerationTask,
  ToolTask,
  createRegistry,
  defineExtension,
  defineTask,
  defineTool,
  defineSignal,
  hook,
  hookTask,
  type Conversation,
  type EntryRecord,
} from '@earendil-works/pi-durable';
import {
  createModels,
  createProvider,
  normalizeContext,
  type Api,
  type AssistantMessage,
  type Model,
  type Message,
  type ProviderStreams,
  type SimpleStreamOptions,
  type ToolCall,
  type ToolResultMessage,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import { maxModelRetries, type ModelStepRetry } from './model-retry.ts';
import { retryDelayMs } from '@earendil-works/pi-ai/utils/retry';
import { EchoError } from '../contracts/index.ts';

type Tool = {
  name: string;
  description: string;
  parameters: object;
  execute(
    id: string,
    args: unknown,
    signal: AbortSignal,
    update: (v: unknown) => void,
  ): Promise<{
    content: ToolResultMessage['content'];
    isError?: boolean;
    details?: unknown;
  }>;
};

type TurnOptions = {
  model: Model<Api>;
  history: Message[];
  contextChars: number;
  tools: Tool[];
  sessionId: string;
  signal: AbortSignal;
  thinkingLevel?: SimpleStreamOptions['reasoning'];
  finishTurn: (input: { message: AssistantMessage; toolResults: ToolResultMessage[] }) => boolean;
  transformContext?: (messages: Message[], signal: AbortSignal) => Promise<Message[]>;
  retryBudget?: { used: number };
  retryPolicy: () => ModelStepRetry | undefined;
  onRetry(attempt: number, delay: number): void;
  streamFn: (
    model: Model<Api>,
    context: TranscriptContext,
    options: SimpleStreamOptions,
    retrying: boolean,
  ) => ReturnType<ProviderStreams['streamSimple']>;
  beforeTool: (
    input: { toolCall: ToolCall; args: ToolCall['arguments']; approved: boolean },
    signal: AbortSignal,
  ) => Promise<
    { block: boolean; reason: string; terminate?: boolean } | { ask: () => Promise<boolean> } | undefined
  >;
  afterTool: (input: { toolCall: ToolCall; isError: boolean }) => Promise<unknown>;
  onEvent: (event: any) => void;
};

const permissionData = z.object({ allow: z.boolean(), scope: z.string() }).strict();
const permission = defineSignal({
  name: 'echo.permission',
  version: 1,
  schema: z.toJSONSchema(permissionData),
});

const finish = defineTask<null, { phase: 'complete' }, { terminate: true }>({
  name: 'echo.finish-delivery',
  version: 1,
  initial: () => ({ phase: 'complete' }),
  phases: {
    complete: (_task, rt, c) =>
      rt.commit(
        () => ({ status: 'terminal', outcome: { status: 'completed', result: { terminate: true } } }),
        c,
      ),
  },
  abort: (_task, rt, c) => rt.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), c),
});

// Keep the model transport in Echo: it owns credentials, protocol adaptations,
// connectivity diagnostics and the single per-step retry budget.
function stream(
  options: TurnOptions,
  context: TranscriptContext,
  args: SimpleStreamOptions,
  retrying: boolean,
  onError: (published: boolean, message: AssistantMessage) => AssistantMessage,
) {
  const events = createAssistantMessageEventStream();
  const source = options.streamFn(
    options.model,
    context,
    {
      ...args,
      sessionId: options.sessionId,
      reasoning: options.thinkingLevel,
    },
    retrying,
  );
  void (async () => {
    let published = false;
    for await (const event of source) {
      if (event.type === 'error') {
        const error = onError(published, event.error);
        events.push({ ...event, error });
        events.end(error);
        return;
      }
      if (event.type !== 'start' && event.type !== 'done') published = true;
      options.onEvent({ type: 'message_update', assistantMessageEvent: event });
      events.push(event);
    }
    events.end(await source.result());
  })().catch((e: unknown) => {
    const error: AssistantMessage = {
      role: 'assistant',
      api: options.model.api,
      provider: options.model.provider,
      model: options.model.id,
      timestamp: Date.now(),
      content: [],
      stopReason: 'error',
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      errorMessage: String(e),
    };
    events.push({ type: 'error', reason: 'error', error });
    events.end(error);
  });
  return events;
}

export class DurableTurn {
  private active?: Conversation;
  private readonly stop = new AbortController();
  constructor(private readonly options: TurnOptions) {}
  abort() {
    this.stop.abort();
    void this.active?.abort(ctx).catch(() => {});
  }
  async steer(message: Extract<Message, { role: 'user' }>) {
    if (!this.active) throw new EchoError('run_not_active', 'Pi 当前没有运行。');
    await this.active.submit(
      { type: 'input', whenBusy: 'steer', whenIdle: 'reject', content: message.content },
      ctx,
    );
  }
  async run(input: Message, requestId: string) {
    const opts = this.options;
    const signal = AbortSignal.any([opts.signal, this.stop.signal]);
    const model = opts.model;
    const models = createModels();
    const registry = createRegistry();
    const messages: Message[] = [...opts.history, input];
    let assistant: AssistantMessage | undefined;
    let failure: unknown;
    let prepared: Message[] | undefined;
    let retries = 0;
    const retry = {
      ...DEFAULT_RETRY_POLICY,
      maxRetries: Math.max(0, maxModelRetries - (opts.retryBudget?.used ?? 0)),
    };
    const api: ProviderStreams = {
      stream: () => {
        throw new Error('Echo requires streamSimple');
      },
      streamSimple: (_model, _context, args) => {
        if (!prepared || failure) throw failure ?? new Error('Missing validated model context');
        const current = prepared;
        prepared = undefined;
        retry.enabled = true;
        retry.baseDelayMs = DEFAULT_RETRY_POLICY.baseDelayMs;
        return stream(
          opts,
          normalizeContext({ messages: current }),
          args ?? {},
          retries > 0,
          (published, message) => {
            const transport = opts.retryPolicy();
            retry.enabled = !published && !!transport?.eligible(message.errorMessage ?? '');
            if (!retry.enabled || retries >= retry.maxRetries || message.stopReason !== 'error')
              return message;
            retry.baseDelayMs = Math.max(
              DEFAULT_RETRY_POLICY.baseDelayMs,
              Math.ceil((transport?.retryAfterMs ?? 0) / 2 ** retries),
            );
            // Preserve status-only errors that the protocol otherwise turns into opaque prose.
            const status = transport?.retryHint;
            return status ? { ...message, errorMessage: [message.errorMessage, status].join(' ') } : message;
          },
        );
      },
    };
    models.setProvider(
      createProvider({
        id: model.provider,
        models: [model],
        api,
        auth: { apiKey: { name: 'Echo transport', resolve: async () => ({ auth: {} }) } },
      }),
    );
    const tools = opts.tools.map((tool) =>
      defineTool({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        // Compact large batches as a whole rather than slicing a JSON tool result at the
        // SDK's display limit. Individual results still respect the model input budget.
        outputLimits: { maxBytes: opts.contextChars * 4, maxLines: opts.contextChars },
        replay: 'unsafe',
        callers: ['model'],
        execute: async (args, invocation) => {
          signal.throwIfAborted();
          const event = { toolName: tool.name, toolCallId: invocation.callId, args };
          opts.onEvent({ type: 'tool_execution_start', ...event });
          const result = await tool.execute(invocation.callId, args, signal, (partialResult) =>
            opts.onEvent({ type: 'tool_execution_update', ...event, partialResult }),
          );
          return { output: result.content, isError: !!result.isError };
        },
      }),
    );
    const publish = (message: AssistantMessage | ToolResultMessage) => {
      messages.push(message);
      opts.onEvent({ type: 'message_end', message });
    };
    const committed = (row: EntryRecord | undefined) => row?.model?.[0];
    let placed = 0;
    registry.install(
      defineExtension({
        name: 'echo.session',
        tools,
        tasks: [finish],
        hooks: [
          hook(GenerationTask, {
            beforeRequest: async ({ messages: live }) => {
              try {
                signal.throwIfAborted();
                // Steered messages are placed by Durable at a tool boundary.
                const incoming = live.filter((m) => m.role === 'user');
                if (placed) messages.push(...incoming.slice(placed));
                placed = incoming.length;
                prepared = opts.transformContext
                  ? await opts.transformContext(messages, signal)
                  : messages.slice();
                return { messages: prepared };
              } catch (e) {
                failure = e;
                throw e;
              }
            },
            afterResponse: (message) => {
              try {
                assistant = message;
                if (message.stopReason === 'error' || message.stopReason === 'aborted') {
                  if (message.stopReason === 'error' && retry.enabled && retries < retry.maxRetries) {
                    retries++;
                    if (opts.retryBudget) opts.retryBudget.used++;
                    opts.onRetry(retries, retryDelayMs(retry, retries));
                  }
                  return;
                }
                retries = 0;
                publish(message);
              } catch (e) {
                failure = e;
                throw e;
              }
            },
            afterTools: async (_id, ids, api, c) => {
              try {
                const rows: ToolResultMessage[] = [];
                for (const id of ids) {
                  const message = committed(await api.entry(id, c));
                  if (message?.role !== 'toolResult') throw Error('Missing committed tool result');
                  rows.push(message);
                  publish(message);
                }
                if (assistant && opts.finishTurn({ message: assistant, toolResults: rows }))
                  return { tasks: [hookTask(finish, null)] };
              } catch (e) {
                failure = e;
                throw e;
              }
            },
          }),
          hook(ToolTask, {
            beforeTool: async (call, api, c) => {
              signal.throwIfAborted();
              if (failure) return { block: 'Cannot verify prior work' };
              const args = structuredClone(call.arguments);
              const answer = await api.readSignal(permission, 'decision', c);
              const granted = answer?.kind === 'value' ? permissionData.parse(answer.value) : undefined;
              if (answer && !granted?.allow) return { block: 'Echo user did not approve this tool call' };
              const decision = await opts.beforeTool({ toolCall: call, args, approved: !!answer }, signal);
              if (decision && 'block' in decision) {
                if (decision.terminate) failure = new EchoError('tool_limit', decision.reason);
                return { block: decision.reason };
              }
              // The call is parked before intent. A wake runs validation again, including
              // canonical path resolution. Only this task and these arguments may proceed.
              const scope = createHash('sha256')
                .update(JSON.stringify([call.name, args]))
                .digest('hex');
              if (granted && granted.scope !== scope) return { block: 'The approved operation changed.' };
              if (decision) {
                if (answer) return { block: 'Permission is no longer valid.' };
                void decision
                  .ask()
                  .catch(() => false)
                  .then((allow) => harness.signal(api.taskId, permission, 'decision', { scope, allow }, ctx))
                  .catch(() => this.abort());
                return { sleep: { signals: [permission.key('decision')] } };
              }
              return { arguments: JSON.parse(JSON.stringify(args)) };
            },
            afterTool: async (call, result) => {
              await opts.afterTool({ toolCall: call, isError: !!result.isError });
              opts.onEvent({
                type: 'tool_execution_end',
                toolCallId: call.id,
                toolName: call.name,
                args: call.arguments,
                isError: result.isError,
                result: { content: result.output ?? [] },
              });
            },
          }),
        ],
      }),
    );
    const harness = await Harness.open(
      new MemoryStorage(),
      {
        models,
        registry,
        settings: () => ({
          compaction: { enabled: false },
          retry,
          stream: { maxRetries: 0 },
          toolExecution: 'sequential',
        }),
        identity: { attribution: null },
      },
      ctx,
    );
    try {
      const conversation = await harness.root(ctx, {
        agent: { model: { provider: model.provider, modelId: model.id } },
      });
      this.active = conversation;
      signal.throwIfAborted();
      opts.onEvent({ type: 'message_end', message: input });
      const submission = await conversation.submit(
        { type: 'input', requestId, content: input.role === 'user' ? input.content : 'Echo system event' },
        ctx,
      );
      const result = await submission.wait(ctx);
      await conversation.waitForIdle(ctx);
      if (failure) throw failure;
      if (assistant?.stopReason === 'error' || assistant?.stopReason === 'aborted')
        opts.onEvent({ type: 'message_end', message: assistant });
      if (signal.aborted) throw new EchoError('pi_aborted', '执行已取消。');
      if (
        result.status !== 'done' &&
        assistant?.stopReason !== 'error' &&
        assistant?.stopReason !== 'aborted' &&
        assistant?.stopReason !== 'length'
      )
        throw new EchoError('pi_failed', String(result.detail ?? result.reason));
      return assistant;
    } finally {
      this.active = undefined;
      await harness.close(ctx);
    }
  }
}
