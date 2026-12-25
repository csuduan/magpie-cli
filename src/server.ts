/** magpie 网关（服务端）辅助：可达性探测与模型列表（OpenAI 兼容 /v1/models）。 */

export interface GatewayProbe {
  reachable: boolean;
  httpStatus?: number;
  detail?: string;
}

export async function probeGateway(server: string, key: string, timeoutMs = 8000): Promise<GatewayProbe> {
  try {
    const res = await fetch(`${server}/v1/models`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401 || res.status === 403) {
      return { reachable: true, httpStatus: res.status, detail: '密钥无效或无权限' };
    }
    return { reachable: true, httpStatus: res.status };
  } catch (err) {
    return { reachable: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

export interface ModelList {
  models: string[];
  detail?: string;
}

export async function listGatewayModels(server: string, key: string, timeoutMs = 8000): Promise<ModelList> {
  let res: Response;
  try {
    res = await fetch(`${server}/v1/models`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { models: [], detail: `无法连接网关：${err instanceof Error ? err.message : String(err)}` };
  }
  if (res.status === 401 || res.status === 403) {
    return { models: [], detail: `HTTP ${res.status}：密钥无效或无权限` };
  }
  if (!res.ok) {
    return { models: [], detail: `HTTP ${res.status}：网关未返回模型列表（可能此 magpie 版本不提供 /v1/models）` };
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return { models: [], detail: '响应不是合法 JSON' };
  }
  const data = (json as { data?: unknown } | null)?.['data'];
  if (!Array.isArray(data)) return { models: [], detail: '响应缺少 data 数组' };
  const models = data
    .map((m) => (m !== null && typeof m === 'object' ? (m as Record<string, unknown>)['id'] : undefined))
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0 && !/[\x00-\x1f\x7f-\x9f]/.test(id))
    .sort((a, b) => a.localeCompare(b));
  return { models: [...new Set(models)] };
}
