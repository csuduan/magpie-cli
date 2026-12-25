/**
 * 事务式应用：备份 → 逐个原子写 → 写后校验 → 任一步失败则整体回滚。
 * 成功后由 recordApplied 把写入记录进 state.json（供漂移检测与 unlink）。
 */
import * as fsp from 'node:fs/promises';
import { createBackup, restoreBackup } from './backup.js';
import { updateState } from './state.js';
import { readFileIfExists, atomicWrite, displayPath } from './fsx.js';
import { canonicalHash, canonicalEqual } from './canon.js';
import { getJsoncValue, getJsoncTable } from './jsonc.js';
import { getTomlTable } from './toml.js';
import { getYamlTable } from './yaml.js';
import { CliError, EXIT } from './ui.js';
async function currentMode(file) {
    try {
        const st = await fsp.stat(file);
        return st.mode & 0o777;
    }
    catch {
        return undefined;
    }
}
/** 条目类 op（JSON 路径值 / TOML 表键值 / YAML 映射键值）。 */
function isEntryKind(op) {
    return op.kind === 'mcp-entry' || op.kind === 'provider-entry' || op.kind === 'model-keys';
}
/** table 模式：读取路径处的键值表（format 分发）。 */
function readOpTable(op, text) {
    switch (op.format) {
        case 'toml': return getTomlTable(text, op.entryPath);
        case 'yaml': return getYamlTable(text, op.entryPath);
        default: return getJsoncTable(text, op.entryPath);
    }
}
/** 校验某个 op 落盘后的文件内容确实与计划一致。 */
export async function verifyOp(op) {
    const found = await readFileIfExists(op.file);
    if (found === undefined) {
        throw new CliError(`写入后文件缺失：${displayPath(op.file)}`);
    }
    if (isEntryKind(op) && op.entryPath !== undefined) {
        const tableMode = op.mode === 'table' || (op.mode === undefined && (op.format === 'toml' || op.format === 'yaml'));
        if (op.action === 'remove-entry') {
            // 删除类 op：目标应不存在（table 模式只要求 magpie 的键消失）
            if (tableMode) {
                const table = readOpTable(op, found.content);
                if (op.tableKeys !== undefined) {
                    if (table !== undefined && op.tableKeys.some((k) => k in table)) {
                        throw new CliError(`写入后校验失败：键应被删除但仍在（${displayPath(op.file)}）`);
                    }
                }
                else if (table !== undefined) {
                    throw new CliError(`写入后校验失败：${op.entryPath.join('.')} 应被删除但仍在（${displayPath(op.file)}）`);
                }
            }
            else {
                const current = getJsoncValue(found.content, op.entryPath);
                if (current !== undefined) {
                    throw new CliError(`写入后校验失败：${op.entryPath.join('.')} 应被删除但仍在（${displayPath(op.file)}）`);
                }
            }
            return;
        }
        if (op.entryValue !== undefined) {
            if (tableMode) {
                const table = readOpTable(op, found.content);
                if (table === undefined) {
                    throw new CliError(`写入后校验失败：${op.entryPath.join('.')} 不存在（${displayPath(op.file)}）`);
                }
                for (const [k, v] of Object.entries(op.entryValue)) {
                    if (!canonicalEqual(table[k], v))
                        throw new CliError(`写入后校验失败：键 ${k} 不一致（${displayPath(op.file)}）`);
                }
            }
            else {
                const current = getJsoncValue(found.content, op.entryPath);
                if (!canonicalEqual(current, op.entryValue)) {
                    throw new CliError(`写入后校验失败：${op.entryPath.join('.')} 与计划不一致（${displayPath(op.file)}）`);
                }
            }
        }
        return;
    }
    if (op.kind === 'env-keys' && op.envPath !== undefined && op.envKeys !== undefined) {
        for (const [key, value] of Object.entries(op.envKeys)) {
            const current = getJsoncValue(found.content, [...op.envPath, key]);
            if (value === undefined) {
                if (current !== undefined)
                    throw new CliError(`写入后校验失败：${key} 应被删除但仍在（${displayPath(op.file)}）`);
            }
            else if (!canonicalEqual(current, value)) {
                throw new CliError(`写入后校验失败：${key} 与计划不一致（${displayPath(op.file)}）`);
            }
        }
    }
}
/**
 * 应用计划。op 应用前会复查文件未被第三方改动（与计划时不一致则中止）。
 * 任何写入或校验失败：从本次备份恢复全部文件后抛出（exit 3）。
 */
export async function applyPlan(env, plan, reason, persist = false) {
    if (plan.conflicts.length)
        throw new CliError('计划存在未解决的冲突。', EXIT.conflict);
    const ops = plan.ops.filter((op) => op.action !== 'keep' && op.nextContent !== undefined);
    const kept = plan.ops.filter((op) => op.action === 'keep').length;
    if (ops.length === 0)
        return { applied: [], kept };
    // 预检：计划到应用之间文件没有变化
    for (const op of ops) {
        const now = await readFileIfExists(op.file);
        if (op.existed) {
            if (now === undefined) {
                throw new CliError(`文件在计划后被删除：${displayPath(op.file)}；请重新运行 sync。`);
            }
            if (now.content !== op.prevContent) {
                throw new CliError(`文件在计划后被外部修改：${displayPath(op.file)}；请重新运行 sync。`);
            }
        }
        else if (now !== undefined) {
            throw new CliError(`文件在计划后被创建：${displayPath(op.file)}；请重新运行 sync。`);
        }
    }
    // 后续操作已经接续前一个操作的结果；只提交最终版本，并在最终文件上复核所有目标。
    const files = new Map(ops.map(op => [op.file, op]));
    const pending = [];
    for (const op of files.values()) {
        pending.push({
            path: op.file,
            existed: op.existed,
            content: op.existed ? op.prevContent : undefined,
            mode: op.existed ? await currentMode(op.file) : undefined,
        });
    }
    const backup = await createBackup(env, reason, pending);
    try {
        for (const op of files.values()) {
            await atomicWrite(op.file, op.nextContent, 0o600);
            if ((await readFileIfExists(op.file))?.content !== op.nextContent)
                throw new CliError('最终文件与预览不一致');
        }
        for (const op of ops)
            await verifyOp(op);
        if (persist)
            await recordApplied(env, ops, backup.id);
    }
    catch (err) {
        // 整体回滚：恢复本次备份涉及的所有文件
        try {
            await restoreBackup(env, backup.id);
        }
        catch (rollbackErr) {
            throw new CliError(`应用失败：${err instanceof Error ? err.message : String(err)}；且回滚也失败：` +
                `${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}。` +
                `备份仍在 ${backup.id}，请手动恢复。`, EXIT.conflict);
        }
        throw new CliError(`应用失败，已全部回滚到写入前状态：${err instanceof Error ? err.message : String(err)}（备份 ${backup.id} 保留）`, EXIT.conflict);
    }
    return { applied: ops, kept, backupId: backup.id };
}
/** 把已应用的写入记入 state.json；删除类操作清除对应记录。 */
export async function recordApplied(env, applied, backupId) {
    const addKeys = [];
    const removeKeys = [];
    for (const op of applied) {
        if (isEntryKind(op) && op.entryPath !== undefined) {
            if (op.action === 'remove-entry')
                removeKeys.push(op.id);
            else if (op.entryValue !== undefined)
                addKeys.push({ key: op.id, file: op.file, path: op.entryPath, hash: canonicalHash(op.entryValue) });
        }
        else if (op.kind === 'env-keys' && op.envPath !== undefined && op.envKeys !== undefined) {
            for (const [key, value] of Object.entries(op.envKeys)) {
                const stateKey = `${op.agent}:env:${key}`;
                if (value === undefined)
                    removeKeys.push(stateKey);
                else
                    addKeys.push({ key: stateKey, file: op.file, path: [...op.envPath, key], hash: canonicalHash(value) });
            }
        }
    }
    const now = new Date().toISOString();
    await updateState(env, state => {
        for (const op of applied) {
            if (op.kind !== 'reset' && !(op.kind === 'profile' && op.nextContent?.trim() === 'null'))
                continue;
            for (const key of Object.keys(state.entries)) {
                if (key.startsWith(`${op.agent}:`) && key !== `${op.agent}:mcp`)
                    delete state.entries[key];
            }
        }
        for (const key of removeKeys)
            delete state.entries[key];
        for (const rec of addKeys) {
            state.entries[rec.key] = { file: rec.file, path: rec.path, hash: rec.hash, updatedAt: now, backupId: backupId ?? '' };
        }
    });
}
