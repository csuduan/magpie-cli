import * as path from 'node:path';
import * as fsp from 'node:fs/promises';
import { backupsDirOf } from './config.js';
import { atomicWrite, readFileIfExists, removeEmptyDirsUpTo } from './fsx.js';
import { sha256 } from './canon.js';
import { CliError } from './ui.js';
import { VERSION } from './version.js';

export interface BackupFileRec {
  /** 原始文件绝对路径。 */
  path: string;
  /** 备份时文件是否存在。 */
  existed: boolean;
  mode: number;
  sha256: string;
  size: number;
  /** blob 文件名（files/ 下的索引）。 */
  blob: string;
}

export interface BackupManifest {
  id: string;
  createdAt: string;
  reason: string;
  magpieCli: string;
  files: BackupFileRec[];
}

export interface PendingBackupFile {
  path: string;
  existed: boolean;
  /** existed=true 时必填。 */
  content?: string;
  mode?: number;
}

function backupIdNow(): string {
  const iso = new Date().toISOString(); // 2026-12-11T10:15:30.123Z
  const compact = iso.replace(/[-:]/g, ''); // 20261211T101530.123Z
  const rand = Math.random().toString(36).slice(2, 6);
  return `${compact}-${rand}`;
}

function manifestPath(dir: string): string {
  return path.join(dir, 'manifest.json');
}

export function backupDirOf(env: NodeJS.ProcessEnv, id: string): string {
  return path.join(backupsDirOf(env), id);
}

/**
 * 创建备份。blob 先写、manifest 最后写（manifest 的存在即“备份完整”标记）。
 * 每个备份目录以 id 命名，恢复时逐文件字节级还原。
 */
export async function createBackup(env: NodeJS.ProcessEnv, reason: string, pending: PendingBackupFile[]): Promise<BackupManifest> {
  if (pending.length === 0) throw new CliError('备份内容为空（没有任何待修改文件）');
  const id = backupIdNow();
  const dir = backupDirOf(env, id);
  const filesDir = path.join(dir, 'files');
  await fsp.mkdir(filesDir, { recursive: true });
  const files: BackupFileRec[] = [];
  for (let i = 0; i < pending.length; i++) {
    const p = pending[i];
    if (p.existed && p.content === undefined) {
      throw new CliError(`备份内部错误：文件 ${p.path} 标记为已存在但未提供内容`);
    }
    const content = p.existed ? (p.content as string) : '';
    const blob = String(i);
    await atomicWrite(path.join(filesDir, blob), content, 0o600);
    files.push({
      path: p.path,
      existed: p.existed,
      mode: p.mode ?? 0o644,
      sha256: sha256(content),
      size: Buffer.byteLength(content, 'utf8'),
      blob,
    });
  }
  const manifest: BackupManifest = { id, createdAt: new Date().toISOString(), reason, magpieCli: VERSION, files };
  await atomicWrite(manifestPath(dir), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

export async function loadManifest(env: NodeJS.ProcessEnv, id: string): Promise<BackupManifest> {
  // id 只允许安全字符，防路径穿越
  if (!/^[0-9TZ.]+-[a-z0-9]+$/i.test(id)) throw new CliError(`备份 ID 不合法：${id}`);
  const found = await readFileIfExists(manifestPath(backupDirOf(env, id)));
  if (found === undefined) throw new CliError(`找不到备份 ${id}（目录不存在或不完整）`);
  try {
    return JSON.parse(found.content) as BackupManifest;
  } catch (err) {
    throw new CliError(`备份清单损坏（${id}）：${err instanceof Error ? err.message : String(err)}`);
  }
}

export interface BackupSummary {
  id: string;
  createdAt: string;
  reason: string;
  fileCount: number;
}

/** 按时间倒序列出完整备份（有 manifest.json 的才算）。 */
export async function listBackups(env: NodeJS.ProcessEnv): Promise<BackupSummary[]> {
  const root = backupsDirOf(env);
  let entries: string[];
  try {
    entries = await fsp.readdir(root);
  } catch {
    return [];
  }
  const out: BackupSummary[] = [];
  for (const id of entries) {
    const found = await readFileIfExists(manifestPath(path.join(root, id)));
    if (found === undefined) continue;
    try {
      const m = JSON.parse(found.content) as BackupManifest;
      out.push({ id: m.id, createdAt: m.createdAt, reason: m.reason, fileCount: m.files.length });
    } catch {
      /* 忽略损坏条目 */
    }
  }
  out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return out;
}

export interface RestoreResult {
  restored: string[];
  removed: string[];
}

/** 恢复备份：existed=true 逐字节还原；existed=false 删除该文件（apply 创建的新文件）。 */
export async function restoreBackup(env: NodeJS.ProcessEnv, id: string): Promise<RestoreResult> {
  const manifest = await loadManifest(env, id);
  const dir = backupDirOf(env, id);
  const restored: string[] = [];
  const removed: string[] = [];
  for (const rec of manifest.files) {
    if (rec.existed) {
      const blob = await readFileIfExists(path.join(dir, 'files', rec.blob));
      if (blob === undefined) throw new CliError(`备份 blob 缺失：${rec.path}`);
      if (sha256(blob.content) !== rec.sha256) throw new CliError(`备份校验失败：${rec.path}`);
      await atomicWrite(rec.path, blob.content, rec.mode);
      restored.push(rec.path);
    } else {
      try {
        await fsp.unlink(rec.path);
        removed.push(rec.path);
        await removeEmptyDirsUpTo(path.dirname(rec.path), path.dirname(path.dirname(rec.path)));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
  }
  return { restored, removed };
}

/** 只保留最近 keep 份完整备份，返回被删除的 id。 */
export async function pruneBackups(env: NodeJS.ProcessEnv, keep: number): Promise<string[]> {
  const all = await listBackups(env);
  const doomed = all.slice(keep);
  const removedIds: string[] = [];
  for (const b of doomed) {
    await fsp.rm(backupDirOf(env, b.id), { recursive: true, force: true });
    removedIds.push(b.id);
  }
  return removedIds;
}
