import { createHash, randomBytes } from 'node:crypto';

export function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function randomId(bytes = 3): string {
  return randomBytes(bytes).toString('hex');
}

/** 按路径取值；路径中任何一段不是对象/数组时返回 undefined。 */
export function getByPath(value: unknown, segments: readonly (string | number)[]): unknown {
  let cur: unknown = value;
  for (const seg of segments) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[seg];
  }
  return cur;
}

/** 稳定序列化：键排序，用于哈希比较，与文件原有顺序无关。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function canonicalHash(value: unknown): string {
  return sha256(stableStringify(value));
}

export function canonicalEqual(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}
