import { type AgentAdapter, type FileRef } from './agents/adapters.js';
import { type MagpieCliConfig, type ResolvedSettings } from './config.js';
import { type Plan, type SyncOptions } from './plan.js';
export interface Preferences {
    model?: string;
    models?: string[];
    /** 独立于默认模型和档位：未指定不托管，all 跟随网关，否则仅显示勾选的 ID。 */
    pickerModels?: 'all' | string[];
    effort?: string;
    modelOnly?: boolean;
    /** pi 专用：密钥明文写入配置（默认走环境变量引用）。 */
    literalKey?: boolean;
}
interface Field extends FileRef {
    key?: string;
    before?: unknown;
    hash: string;
}
export interface Profile {
    agent: string;
    server: string;
    preferences: Preferences;
    fields: Field[];
}
export declare function selectAgent(env: NodeJS.ProcessEnv, config: MagpieCliConfig, ids?: string[], mcpOnly?: boolean): AgentAdapter;
export declare function loadProfile(env: NodeJS.ProcessEnv, agent: string): Promise<{
    file: string;
    raw: string | undefined;
    profile: Profile | null;
}>;
type Snapshot = Awaited<ReturnType<typeof loadProfile>>;
export declare function gatewayModels(settings: ResolvedSettings): Promise<string[]>;
export declare function selectedModels(selection: Preferences['pickerModels'], models: string[]): string[] | undefined;
export declare function needsLaunchEnv(a: AgentAdapter, prefs?: Preferences): boolean;
export declare function prepareSync(env: NodeJS.ProcessEnv, config: MagpieCliConfig, settings: ResolvedSettings, a: AgentAdapter, snapshot: Snapshot, preferences: Preferences, opts?: SyncOptions): Promise<Plan>;
export declare function commit(env: NodeJS.ProcessEnv, config: MagpieCliConfig, plan: Plan, reason: string): Promise<import("./apply.js").ApplyOutcome>;
export type ResetMode = 'original' | 'default';
export declare function prepareReset(env: NodeJS.ProcessEnv, config: MagpieCliConfig, a: AgentAdapter, mode: ResetMode, force?: boolean): Promise<Plan>;
export declare function inspectAgent(env: NodeJS.ProcessEnv, a: AgentAdapter): Promise<{
    snapshot: {
        file: string;
        raw: string | undefined;
        profile: Profile | null;
    };
    model: string;
    active: string;
    url: string | undefined;
    local: boolean;
    managed: boolean;
}>;
export {};
