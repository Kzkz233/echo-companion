import type { ExecutionUpdate } from '../contracts/execution.ts';
const stringify = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v ?? ''));
export function piEvent(event: any): ExecutionUpdate | undefined {
  if (event.type === 'message_end' && event.message.role === 'assistant') {
    const text = (event.message.content ?? []).filter((part: any) => part.type === 'text').map((part: any) => part.text).join('');
    if (text) return { id: 'message-' + event.message.timestamp, kind: 'message', title: '模型输出', state: 'completed', text };
  }
  if (event.type.startsWith('tool_execution_'))
    return {
      id: String(event.toolCallId),
      kind: ['bash', 'powershell'].includes(event.toolName) ? 'command' :
        ['write', 'edit'].includes(event.toolName) ? 'files' : 'tool',
      title: String(event.toolName ?? '工具'),
      state:
        event.type === 'tool_execution_end' ? (event.isError ? 'failed' : 'completed') : 'running',
      ...(event.args !== undefined ? { detail: stringify(event.args) } : {}),
      ...(event.result !== undefined || event.partialResult !== undefined
        ? { text: toolText(event.result ?? event.partialResult) }
        : {}),
    };
  if (event.type === 'message_update' && event.assistantMessageEvent.type === 'thinking_delta')
    return {
      id: 'thinking',
      kind: 'thinking',
      title: '思考摘要',
      state: 'running',
      delta: event.assistantMessageEvent.delta,
    };
}
function toolText(result: any) {
  if (typeof result?.details?.diff === 'string') return result.details.diff;
  if (Array.isArray(result?.content)) return result.content.map((part: any) =>
    part.type === 'text' ? part.text : part.type === 'image' ? '[image]' : '').filter(Boolean).join('\n');
  return stringify(result);
}
