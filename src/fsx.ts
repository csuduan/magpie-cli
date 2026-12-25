import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { CliError } from './ui.js';

export function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function displayPath(p: string): string {
  const home = os.homedir();
  if (p === home) return '~';
  if (p.startsWith(home + path.sep)) return '~' + p.slice(home.length);
  return p;
}

export interface ExistingFile {
  content: string;
  /** stat.mode 低位权限位，例如 0o644。 */
  mode: number;
  absolutePath: string;
}

/** 读取文件（UTF-8）；不存在时返回 undefined，其他 I/O 错误照常抛出。 */
export async function readFileIfExists(file: string): Promise<ExistingFile | undefined> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await fsp.open(file, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  try {
    const content = await handle.readFile('utf8');
    const st = await handle.stat();
    return { content, mode: st.mode & 0o777, absolutePath: path.resolve(file) };
  } finally {
    await handle.close();
  }
}

export function fileExists(file: string): boolean {
  try {
    fs.accessSync(file);
    return true;
  } catch {
    return false;
  }
}

export function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 原子写文件：同目录临时文件 + fsync + rename。
 * 临时文件名带 pid 与随机后缀，避免并发冲突。
 */
export async function atomicWrite(file: string, content: string, mode = 0o600): Promise<void> {
  const dir = path.dirname(file);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.magpie-cli-tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  let realFile = file;
  try {
    // 若目标本身是符号链接，rename 会替换链接本身；这里改为写真实路径，保住链接。
    realFile = fs.realpathSync(file);
  } catch {
    /* ENOENT：新文件，无需解析 */
  }
  const tmp2 = realFile === file ? tmp : path.join(path.dirname(realFile), path.basename(tmp));
  const handle = await fsp.open(tmp2, 'w', mode);
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (mode !== undefined) await fsp.chmod(tmp2, mode);
  await fsp.rename(tmp2, realFile);
}

export interface LockHandle {
  release(): Promise<void>;
}

/**
 * 简单目录锁：mkdir 独占创建；超过 staleMs 视为残留锁并接管。
 * 供 backup/state 等写操作串行化，避免两台进程互相踩踏。
 */
export async function withLock<T>(lockDir: string, staleMs: number, fn: () => Promise<T>): Promise<T> {
  await fsp.mkdir(path.dirname(lockDir), { recursive: true });
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      await fsp.mkdir(lockDir); // 独占创建即获锁
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const stale = Date.now() - (await statMtime(lockDir));
      if (stale > staleMs) {
        await fsp.rm(lockDir, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) {
        throw new CliError(`获取锁超时（${displayPath(lockDir)}）：是否有其他 magpie-cli 正在运行？`);
      }
      await sleep(120);
    }
  }
  try {
    return await fn();
  } finally {
    await fsp.rm(lockDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function statMtime(dir: string): Promise<number> {
  try {
    return (await fsp.stat(dir)).mtimeMs;
  } catch {
    return Date.now(); // 刚被别人删掉：按新锁对待
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 深度删除空目录链（用于 restore 清理已不存在文件的空父目录，最多到 stopAt）。 */
export async function removeEmptyDirsUpTo(dir: string, stopAt: string): Promise<void> {
  let cur = dir;
  const stop = path.resolve(stopAt);
  while (path.resolve(cur) !== stop && path.resolve(cur) !== path.parse(path.resolve(cur)).root) {
    try {
      await fsp.rmdir(cur);
    } catch {
      return; // 非空或不存在：停止
    }
    cur = path.dirname(cur);
  }
}
