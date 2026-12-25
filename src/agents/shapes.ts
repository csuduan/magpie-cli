/**
 * magpie MCP Router（hub）接入形状。
 * 每个本地 agent 只需要一条名为 `magpie` 的 MCP 服务，指向
 * `<gateway>/mcp/magpie/hub/<agent>`（Streamable HTTP）。
 * 工具的分配在服务端 Library 里管理，本地无需维护工具清单。
 */

export type EntryShape = 'claude' | 'opencode' | 'gemini';

export interface EntrySpec {
  serverUrl: string;
  key: string;
  agentId: string;
}

export function hubUrl(server: string, agentId: string): string {
  return `${server}/mcp/magpie/hub/${encodeURIComponent(agentId)}`;
}

/** 判断既有条目的 url 是否指向同一网关（hub 路径或 /v1 provider 端点，origin 一致即可）。 */
export function isSameGatewayHubUrl(value: unknown, server: string): boolean {
  if (typeof value !== 'string') return false;
  const prefix = `${server}/mcp/magpie/hub/`;
  if (value.startsWith(prefix)) return true;
  if (value === `${server}/v1` || value.startsWith(`${server}/v1/`)) return true;
  // 容忍尾部多一段路径或查询串；最终退到 origin 比较（hub 与 provider 同源）
  try {
    const a = new URL(value);
    const b = new URL(server);
    if (a.origin !== b.origin) return false;
    const bPath = b.pathname.replace(/\/+$/, '');
    const fullPath = `${bPath}/mcp/magpie/hub/`;
    return a.pathname.startsWith(fullPath) || a.pathname === `${bPath}/v1` || a.pathname.startsWith(`${bPath}/v1/`);
  } catch {
    return false;
  }
}

export function extractEntryUrl(entry: unknown): string | undefined {
  if (entry === null || typeof entry !== 'object') return undefined;
  const obj = entry as Record<string, unknown>;
  if (typeof obj['url'] === 'string') return obj['url'];
  if (typeof obj['httpUrl'] === 'string') return obj['httpUrl'];
  // provider 块：OpenCode 形状 { options: { baseURL } }
  const options = obj['options'];
  if (options !== null && typeof options === 'object') {
    const baseURL = (options as Record<string, unknown>)['baseURL'];
    if (typeof baseURL === 'string') return baseURL;
  }
  // provider 块：Codex 形状 { base_url } / Hermes 形状 { base_url }
  if (typeof obj['base_url'] === 'string') return obj['base_url'];
  // provider 块：pi 形状 { baseUrl } / dsh 形状 { baseURL }
  if (typeof obj['baseUrl'] === 'string') return obj['baseUrl'];
  if (typeof obj['baseURL'] === 'string') return obj['baseURL'];
  return undefined;
}

/** 各形状的 MCP 条目值。 */
export function buildMcpEntry(shape: EntryShape, spec: EntrySpec): unknown {
  const url = hubUrl(spec.serverUrl, spec.agentId);
  const headers = { Authorization: `Bearer ${spec.key}` };
  switch (shape) {
    case 'claude':
      return { type: 'http', url, headers };
    case 'opencode':
      return { type: 'remote', url, headers, enabled: true };
    case 'gemini':
      return { httpUrl: url, headers };
  }
}

/** Codex 走 TOML：[mcp_servers.magpie] 表内的键值。 */
export function buildCodexTableEntries(serverUrl: string, key: string): Record<string, unknown> {
  return {
    url: hubUrl(serverUrl, 'codex'),
    http_headers: { Authorization: `Bearer ${key}` },
  };
}
