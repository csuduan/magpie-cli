import { type ParsedArgs } from './util.js';
/** `magpie-cli restore --list` 或 `magpie-cli restore <id> [--yes]`：字节级恢复备份。 */
export declare function runRestore(env: NodeJS.ProcessEnv, args: ParsedArgs): Promise<number>;
/** `magpie-cli backups [--prune N]`：列出备份；可裁剪只保留最近 N 份。 */
export declare function runBackups(env: NodeJS.ProcessEnv, args: ParsedArgs): Promise<number>;
