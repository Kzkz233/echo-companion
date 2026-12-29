import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

type Call = {
  title?: string;
  kind?: string;
  name?: string;
  rawInput?: unknown;
  args?: unknown;
  conflict?: boolean;
};

const identifier = z.string().min(1).max(200);
const params = z.record(z.string(), z.unknown());
const envelope = z.union([
  z
    .strictObject({ ServerName: identifier, ToolName: identifier, Arguments: params })
    .transform((v) => ({ server: v.ServerName, tool: v.ToolName, input: v.Arguments })),
  z
    .strictObject({ serverName: identifier, toolName: identifier, arguments: params })
    .transform((v) => ({ server: v.serverName, tool: v.toolName, input: v.arguments })),
  z
    .strictObject({ server: identifier, tool: identifier, arguments: params })
    .transform((v) => ({ server: v.server, tool: v.tool, input: v.arguments })),
]);

export const shellTitle = (title?: string) =>
  /^(pwsh|powershell|bash|shell|terminal|cmd)(?:\.exe)?\b/i.test(title?.trim() ?? '');

// Metadata can arrive in the announcement, a partial update, or the permission
// request. Never use a display title as authority or splice conflicting calls.
export function mergeCall(prior: Call | undefined, next: Call): Call {
  const result = { ...prior };
  for (const field of ['name', 'kind', 'rawInput', 'args', 'title'] as const) {
    const value = next[field];
    if (value == null) continue;
    if (result[field] != null && field !== 'title' && !isDeepStrictEqual(result[field], value))
      result.conflict = true;
    Object.assign(result, { [field]: value });
  }
  if (shellTitle(prior?.title)) result.conflict = true;
  return result;
}

export function mcpInvocation(call: Call) {
  if (
    call.conflict ||
    shellTitle(call.title) ||
    (call.kind && !['execute', 'other'].includes(call.kind)) ||
    (call.name && !['call_mcp_tool', 'mcp_call', 'mcp_tool_call'].includes(call.name))
  )
    return;
  const raw = envelope.safeParse(call.rawInput ?? call.args);
  if (!raw.success) return;
  if (call.args != null && call.rawInput != null) {
    const alt = envelope.safeParse(call.args);
    if (!alt.success || !isDeepStrictEqual(raw.data, alt.data)) return;
  }
  return raw.data;
}
