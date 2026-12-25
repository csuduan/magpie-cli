import * as path from 'node:path';
import { stateFileOf } from './config.js';
import { atomicWrite, readFileIfExists, withLock } from './fsx.js';

/** state.json 里的一条托管记录：magpie-cli 写过什么、写在哪、值是什么。 */
export interface EntryRecord {
  file: string;
  /** 值所在路径（JSON 路径或 TOML 表+键的语义路径）。 */
  path: string[];
  /** 写入值的 canonical hash，用于识别“这条是我们写的”。 */
  hash: string;
  updatedAt: string;
  backupId: string;
}

export interface CliState {
  version: 1;
  entries: Record<string, EntryRecord>;
}

export function emptyState(): CliState {
  return { version: 1, entries: {} };
}

export async function readState(env: NodeJS.ProcessEnv): Promise<{ state: CliState; existed: boolean }> {
  const file = stateFileOf(env);
  const found = await readFileIfExists(file);
  if (found === undefined) return { state: emptyState(), existed: false };
  try {
    const parsed = JSON.parse(found.content) as CliState;
    if (parsed === null || typeof parsed !== 'object' || typeof parsed.entries !== 'object' || parsed.entries === null) {
      return { state: emptyState(), existed: true };
    }
    return { state: parsed, existed: true };
  } catch {
    return { state: emptyState(), existed: true };
  }
}

export async function updateState(
  env: NodeJS.ProcessEnv,
  mutate: (state: CliState) => void,
): Promise<void> {
  const file = stateFileOf(env);
  const lockDir = path.join(path.dirname(file), 'locks', 'state');
  await withLock(lockDir, 30_000, async () => {
    const { state } = await readState(env);
    mutate(state);
    await atomicWrite(file, JSON.stringify(state, null, 2) + '\n');
  });
}

/** 记录一条托管写入。 */
export async function recordEntry(env: NodeJS.ProcessEnv, key: string, rec: EntryRecord): Promise<void> {
  await updateState(env, (state) => {
    state.entries[key] = rec;
  });
}

/** 删除若干托管记录（unlink 用）。 */
export async function removeEntries(env: NodeJS.ProcessEnv, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await updateState(env, (state) => {
    for (const k of keys) delete state.entries[k];
  });
}

export function entryKeysForAgent(state: CliState, agentId: string): string[] {
  const prefix = `${agentId}:`;
  return Object.keys(state.entries).filter((k) => k.startsWith(prefix));
}
