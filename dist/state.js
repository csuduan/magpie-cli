import * as path from 'node:path';
import { stateFileOf } from './config.js';
import { atomicWrite, readFileIfExists, withLock } from './fsx.js';
export function emptyState() {
    return { version: 1, entries: {} };
}
export async function readState(env) {
    const file = stateFileOf(env);
    const found = await readFileIfExists(file);
    if (found === undefined)
        return { state: emptyState(), existed: false };
    try {
        const parsed = JSON.parse(found.content);
        if (parsed === null || typeof parsed !== 'object' || typeof parsed.entries !== 'object' || parsed.entries === null) {
            return { state: emptyState(), existed: true };
        }
        return { state: parsed, existed: true };
    }
    catch {
        return { state: emptyState(), existed: true };
    }
}
export async function updateState(env, mutate) {
    const file = stateFileOf(env);
    const lockDir = path.join(path.dirname(file), 'locks', 'state');
    await withLock(lockDir, 30_000, async () => {
        const { state } = await readState(env);
        mutate(state);
        await atomicWrite(file, JSON.stringify(state, null, 2) + '\n');
    });
}
/** 记录一条托管写入。 */
export async function recordEntry(env, key, rec) {
    await updateState(env, (state) => {
        state.entries[key] = rec;
    });
}
/** 删除若干托管记录（unlink 用）。 */
export async function removeEntries(env, keys) {
    if (keys.length === 0)
        return;
    await updateState(env, (state) => {
        for (const k of keys)
            delete state.entries[k];
    });
}
export function entryKeysForAgent(state, agentId) {
    const prefix = `${agentId}:`;
    return Object.keys(state.entries).filter((k) => k.startsWith(prefix));
}
