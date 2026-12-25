import { listBackups, loadManifest, restoreBackup, pruneBackups } from '../backup.js';
import { displayPath } from '../fsx.js';
import { confirm, say, succeed, warn, usageError, EXIT } from '../ui.js';
import { hasFlag } from './util.js';
/** `magpie-cli restore --list` 或 `magpie-cli restore <id> [--yes]`：字节级恢复备份。 */
export async function runRestore(env, args) {
    if (args.flags['list'] === true || args.positionals.length === 0) {
        if (args.positionals.length === 0 && args.flags['list'] !== true) {
            throw usageError('用法：magpie-cli restore <备份ID>（先 magpie-cli backups 查看，或 restore --list）');
        }
        const all = await listBackups(env);
        if (all.length === 0) {
            say('还没有任何备份。');
            return EXIT.ok;
        }
        say('备份（新→旧）：');
        for (const b of all) {
            say(`  ${b.id}  ${b.createdAt}  ${b.fileCount} 个文件  原因：${b.reason}`);
        }
        say('');
        say('恢复：magpie-cli restore <备份ID>');
        return EXIT.ok;
    }
    const id = args.positionals[0];
    const manifest = await loadManifest(env, id);
    say(`备份 ${manifest.id}（${manifest.createdAt}，原因：${manifest.reason}）涉及：`);
    for (const f of manifest.files) {
        say(`  ${f.existed ? '恢复' : '删除'} ${displayPath(f.path)}`);
    }
    if (manifest.files.every((f) => !f.existed)) {
        warn('该备份只涉及“新建文件”的回滚：恢复将删除这些文件。');
    }
    const ok = await confirm('确认恢复？当前文件内容将被备份时的内容覆盖。', { assumeYes: args.flags['yes'] === true });
    if (!ok) {
        say('已取消。');
        return EXIT.ok;
    }
    const result = await restoreBackup(env, id);
    for (const p of result.restored)
        succeed(`已恢复 ${displayPath(p)}`);
    for (const p of result.removed)
        succeed(`已删除（备份时不存在）${displayPath(p)}`);
    warn('提示：恢复不会回滚 magpie-cli 的 state 记录；如需重新同步，直接运行 magpie-cli sync。');
    return EXIT.ok;
}
/** `magpie-cli backups [--prune N]`：列出备份；可裁剪只保留最近 N 份。 */
export async function runBackups(env, args) {
    const pruneRaw = args.flags['prune'];
    if (typeof pruneRaw === 'string') {
        const keep = Number.parseInt(pruneRaw, 10);
        if (!Number.isInteger(keep) || keep < 1)
            throw usageError('--prune 需要一个 ≥1 的整数');
        const removed = await pruneBackups(env, keep);
        if (removed.length === 0)
            say(`保留最近 ${keep} 份：没有需要清理的旧备份。`);
        else
            for (const id of removed)
                succeed(`已清理 ${id}`);
    }
    const all = await listBackups(env);
    if (all.length === 0) {
        say('还没有任何备份。');
        return EXIT.ok;
    }
    say(`共 ${all.length} 份备份（新→旧）：`);
    for (const b of all) {
        say(`  ${b.id}  ${b.createdAt}  ${b.fileCount} 个文件  原因：${b.reason}`);
    }
    say('');
    say(hasFlag(args, 'json') ? '' : '恢复：magpie-cli restore <备份ID>');
    return EXIT.ok;
}
