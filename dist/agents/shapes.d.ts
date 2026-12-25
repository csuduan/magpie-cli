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
export declare function hubUrl(server: string, agentId: string): string;
/** 判断既有条目的 url 是否指向同一网关（hub 路径或 /v1 provider 端点，origin 一致即可）。 */
export declare function isSameGatewayHubUrl(value: unknown, server: string): boolean;
export declare function extractEntryUrl(entry: unknown): string | undefined;
/** 各形状的 MCP 条目值。 */
export declare function buildMcpEntry(shape: EntryShape, spec: EntrySpec): unknown;
/** Codex 走 TOML：[mcp_servers.magpie] 表内的键值。 */
export declare function buildCodexTableEntries(serverUrl: string, key: string): Record<string, unknown>;
