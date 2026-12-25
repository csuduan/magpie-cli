/**
 * 极简 MCP Streamable HTTP 客户端：只做 initialize → initialized →
 * tools/list（带分页），用于 doctor/status 探测 hub 是否可用。
 * 响应可能是 JSON 或 SSE（data: 行），两者都解析。
 */
import { VERSION } from './version.js';

export type ProbeStatus = 'ok' | 'unauthorized' | 'router-off' | 'server-error' | 'unreachable' | 'protocol-error';

export interface ProbeResult {
  status: ProbeStatus;
  toolCount?: number;
  tools?: string[];
  instructions?: string;
  /** 人类可读的补充说明（已脱敏）。 */
  detail?: string;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: { tools?: { name?: unknown }[]; nextCursor?: unknown; instructions?: unknown } | unknown;
  error?: { code?: unknown; message?: unknown };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** 从 JSON 或 SSE 文本中提取所有 JSON-RPC 响应对象。 */
function extractResponses(contentType: string, bodyText: string): JsonRpcResponse[] {
  if (/text\/event-stream/i.test(contentType) || /^\s*(event|data|id|retry):/m.test(bodyText)) {
    const out: JsonRpcResponse[] = [];
    for (const line of bodyText.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === '' || payload === '[DONE]') continue;
      try {
        out.push(JSON.parse(payload) as JsonRpcResponse);
      } catch {
        /* 忽略无法解析的 data 行 */
      }
    }
    return out;
  }
  try {
    return [JSON.parse(bodyText) as JsonRpcResponse];
  } catch {
    return [];
  }
}

interface CallOutcome {
  httpStatus: number;
  sessionId?: string;
  responses: JsonRpcResponse[];
  rawBody?: string;
}

async function rpcCall(
  url: string,
  key: string,
  body: unknown,
  sessionId: string | undefined,
  timeoutMs: number,
): Promise<CallOutcome> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${key}`,
  };
  if (sessionId !== undefined) headers['mcp-session-id'] = sessionId;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const outSession = res.headers.get('mcp-session-id') ?? undefined;
  let text: string | undefined;
  let responses: JsonRpcResponse[] = [];
  if (res.status !== 202) {
    text = await res.text();
    responses = extractResponses(res.headers.get('content-type') ?? '', text);
  }
  return { httpStatus: res.status, sessionId: outSession ?? sessionId, responses, rawBody: text };
}

function classifyHttp(status: number, bodyText: string | undefined): ProbeResult {
  if (status === 401 || status === 403) {
    return { status: 'unauthorized', detail: `HTTP ${status}：网关密钥无效或无权限` };
  }
  if (status === 404) {
    return {
      status: 'router-off',
      detail: 'HTTP 404：该路径不存在——可能 MCP Router 未开启（服务端运行 `magpie library mcp router on`），或 hub 地址不对',
    };
  }
  if (status >= 500) {
    return { status: 'server-error', detail: `HTTP ${status}：网关服务端错误${bodyText !== undefined && bodyText !== '' ? `：${bodyText.slice(0, 200)}` : ''}` };
  }
  return { status: 'protocol-error', detail: `HTTP ${status}（非预期状态码）` };
}

function protocolErrorMessage(responses: JsonRpcResponse[]): string | undefined {
  for (const r of responses) {
    if (isObject(r.error) && typeof r.error['message'] === 'string') return r.error['message'];
  }
  return undefined;
}

/** 探测 hub：<gateway>/mcp/magpie/hub/<agent>。 */
export async function probeHub(url: string, key: string, timeoutMs = 8000): Promise<ProbeResult> {
  let init: CallOutcome;
  try {
    init = await rpcCall(
      url,
      key,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'magpie-cli', version: VERSION } },
      },
      undefined,
      timeoutMs,
    );
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { status: 'unreachable', detail: `无法连接：${reason}` };
  }
  if (init.httpStatus !== 200) return classifyHttp(init.httpStatus, init.rawBody);
  const initOk = init.responses.some((r) => isObject(r.result));
  if (!initOk) {
    return { status: 'protocol-error', detail: protocolErrorMessage(init.responses) ?? 'initialize 未返回结果' };
  }
  const session = init.sessionId;
  // 发出 initialized 通知（202/空响应都算正常）
  try {
    await rpcCall(url, key, { jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, session, timeoutMs);
  } catch {
    /* 通知失败不致命 */
  }

  const tools: string[] = [];
  let instructions: string | undefined;
  let cursor: string | undefined;
  let page = 0;
  try {
    for (;;) {
      const params: Record<string, unknown> = {};
      if (cursor !== undefined) params['cursor'] = cursor;
      const call = await rpcCall(url, key, { jsonrpc: '2.0', id: 10 + page, method: 'tools/list', params }, session, timeoutMs);
      if (call.httpStatus !== 200) return classifyHttp(call.httpStatus, call.rawBody);
      const ok = call.responses.find((r) => isObject(r.result));
      if (ok === undefined) {
        return { status: 'protocol-error', detail: protocolErrorMessage(call.responses) ?? 'tools/list 未返回结果' };
      }
      const result = ok.result as { tools?: { name?: unknown }[]; nextCursor?: unknown; instructions?: unknown };
      for (const t of result.tools ?? []) {
        if (typeof t?.name === 'string') tools.push(t.name);
      }
      if (typeof result.instructions === 'string' && instructions === undefined) instructions = result.instructions;
      if (typeof result.nextCursor === 'string' && result.nextCursor !== '') {
        cursor = result.nextCursor;
        page++;
        if (page > 20) break; // 防御性上限
      } else {
        break;
      }
    }
  } catch (err) {
    // 已初始化成功，只是列表失败：仍视为可达
    const reason = err instanceof Error ? err.message : String(err);
    return { status: 'protocol-error', toolCount: tools.length, detail: `tools/list 失败：${reason}` };
  }
  return { status: 'ok', toolCount: tools.length, tools, instructions };
}

/** 从 hub instructions 里摘出“未授予该调用方”的工具行（服务端 Library 里没勾的）。 */
export function extractWithheldTools(instructions: string | undefined): string[] {
  if (instructions === undefined) return [];
  const out: string[] = [];
  for (const line of instructions.split('\n')) {
    if (/not given to this caller/i.test(line)) {
      const m = /`([^`]+)`/.exec(line);
      out.push(m !== null ? m[1] : line.trim());
    }
  }
  return out;
}
