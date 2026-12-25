import * as readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

/** 统一退出码：0 成功；1 一般错误；2 用法错误；3 存在冲突/应用失败已回滚。 */
export const EXIT = {
  ok: 0,
  error: 1,
  usage: 2,
  conflict: 3,
} as const;

export class CliError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode: number = EXIT.error) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
  }
}

export function usageError(message: string): CliError {
  return new CliError(message, EXIT.usage);
}

export function conflictError(message: string): CliError {
  return new CliError(message, EXIT.conflict);
}

export function say(text = ''): void {
  process.stdout.write(text + '\n');
}

export function warn(text: string): void {
  process.stderr.write(`⚠ ${text}\n`);
}

export function fail(text: string): void {
  process.stderr.write(`✗ ${text}\n`);
}

export function succeed(text: string): void {
  process.stdout.write(`✓ ${text}\n`);
}

/**
 * 将疑似敏感的字符串打码：保留首尾各 2 个字符（若长度允许），其余以 * 代替。
 * 任意非空字符串都会被打码，绝不原样输出密钥。
 */
export function maskSecret(value: string): string {
  if (value.length === 0) return '(空)';
  if (value.length <= 8) return '*'.repeat(Math.max(4, value.length));
  const head = value.slice(0, 2);
  const tail = value.slice(-2);
  return `${head}${'*'.repeat(Math.min(12, value.length - 4))}${tail}`;
}

/** 掩码形如 "Bearer xxx" / "Bearer xxx" 的鉴权头。 */
export function maskAuthHeader(value: unknown): string {
  if (typeof value !== 'string') return JSON.stringify(value) ?? '(未知)';
  const m = /^Bearer\s+(.+)$/i.exec(value.trim());
  if (m) return `Bearer ${maskSecret(m[1])}`;
  return maskSecret(value);
}

const SENSITIVE_KEY_RE = /(authorization|token|secret|password|passwd|api[-_]?key|gateway[-_]?key|bearer)/i;

/** 打码一个待写入条目，供预览输出。仅按键名判断，密钥永不完整出现。 */
export function maskValueTree(value: unknown, keyHint = ''): string {
  if (typeof value === 'string') {
    if (SENSITIVE_KEY_RE.test(keyHint) || /^Bearer\s/i.test(value.trim())) return maskAuthHeader(value);
    return JSON.stringify(value);
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? '(未知)';
  if (Array.isArray(value)) return `[${value.map((v) => maskValueTree(v, keyHint)).join(', ')}]`;
  const obj = value as Record<string, unknown>;
  const parts = Object.entries(obj).map(([k, v]) => `${JSON.stringify(k)}: ${maskValueTree(v, k)}`);
  return `{ ${parts.join(', ')} }`;
}

export interface ConfirmOptions {
  /** 跳过交互直接确认（--yes）。 */
  assumeYes: boolean;
  /** 非交互且未给 --yes 时，是否直接报错（默认 true）。 */
  requireInteractive?: boolean;
}

/** y/n 确认。非 TTY 且未给 --yes 时报错，避免脚本里卡死或误操作。 */
export async function confirm(question: string, opts: ConfirmOptions): Promise<boolean> {
  if (opts.assumeYes) return true;
  if (!input.isTTY) {
    if (opts.requireInteractive !== false) {
      throw new CliError('当前不是交互式终端：请加 --yes 显式确认，或先运行带 --dry-run 的预览。');
    }
    return false;
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}
