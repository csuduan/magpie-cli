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
export declare function emptyState(): CliState;
export declare function readState(env: NodeJS.ProcessEnv): Promise<{
    state: CliState;
    existed: boolean;
}>;
export declare function updateState(env: NodeJS.ProcessEnv, mutate: (state: CliState) => void): Promise<void>;
/** 记录一条托管写入。 */
export declare function recordEntry(env: NodeJS.ProcessEnv, key: string, rec: EntryRecord): Promise<void>;
/** 删除若干托管记录（unlink 用）。 */
export declare function removeEntries(env: NodeJS.ProcessEnv, keys: string[]): Promise<void>;
export declare function entryKeysForAgent(state: CliState, agentId: string): string[];
