import { type MagpieCliConfig, type ResolvedSettings } from '../config.js';
import { CliError } from '../ui.js';
/** cli.ts 解析后的参数。 */
export interface ParsedArgs {
    positionals: string[];
    flags: Record<string, string | boolean>;
}
export declare function flagValue(args: ParsedArgs, name: string): string | undefined;
export declare function hasFlag(args: ParsedArgs, name: string): boolean;
/** 解析 --agents a,b,c 逗号列表。 */
export declare function parseAgentList(args: ParsedArgs): string[] | undefined;
export interface LoadedContext {
    config: MagpieCliConfig;
    configFile: string;
    configExisted: boolean;
    settings: ResolvedSettings;
}
export declare function loadContext(env: NodeJS.ProcessEnv, args: ParsedArgs): Promise<LoadedContext>;
/** 应用成功后的备份保留策略。 */
export declare function backupKeep(config: MagpieCliConfig): number;
export declare function requirePositional(args: ParsedArgs, index: number, what: string): string;
export declare function unreachable(reason: string): CliError;
