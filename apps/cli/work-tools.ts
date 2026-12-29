// Private ACP stdio adapter. No listening port, persistent token or user configuration.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
const url = process.env.ECHO_WORK_URL,
  ticket = process.env.ECHO_WORK_TICKET;
if (!ticket || !url || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(url))
  throw Error('Missing Echo task session');
const endpoint = url + '/cli';
let seq = 0;
async function request(method: string, params: unknown) {
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + ticket, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
  });
  if (response.status === 401) throw Error('工作会话已结束或访问已撤销。');
  const body = (await response.json()) as any;
  if (!response.ok || body.error) throw Error(body.error?.message ?? '任务工具调用失败。');
  return body.result;
}
const app = new Server({ name: 'Echo task tools', version: '1.0.0' }, { capabilities: { tools: {} } });
app.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await request('work.tools', {}) }));
app.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    const result = await request('work.call', { tool: params.name, input: params.arguments ?? {} });
    return { content: [{ type: 'text', text: JSON.stringify(result ?? null) }] };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: (error as Error).message }] };
  }
});
await app.connect(new StdioServerTransport());
