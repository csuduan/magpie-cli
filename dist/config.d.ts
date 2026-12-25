/** CLI 自身状态目录（可用 MAGPIE_CLI_HOME 覆盖，测试用）。 */
export declare function cliHome(env: NodeJS.ProcessEnv): string;
export declare function configFileOf(env: NodeJS.ProcessEnv): string;
export declare function stateFileOf(env: NodeJS.ProcessEnv): string;
export declare function backupsDirOf(env: NodeJS.ProcessEnv): string;
/** agent 覆盖项：内置 agent 可覆盖开关/路径；也可用来自定义全新 agent。 */
export interface AgentOverride {
    /** false = 跳过该 agent */
    enabled?: boolean;
    /** 自定义 agent：配置文件路径（支持 ~）。 */
    file?: string;
    /** 文件格式；缺省按扩展名推断（.toml→toml，.yaml/.yml→yaml，.jsonc→jsonc，其余 json）。 */
    format?: 'json' | 'jsonc' | 'toml' | 'yaml';
    /** MCP 条目所在对象路径，例如 ["mcpServers","magpie"] 或 TOML 表 ["mcp_servers","magpie"]。 */
    path?: string[];
    /** 条目形状：claude（type:http）| opencode（type:remote+enabled）| gemini（httpUrl）。 */
    shape?: 'claude' | 'opencode' | 'gemini';
    /** 可选：模型网关 env 写入目标（JSON 文件 + env 对象路径）。 */
    env_file?: string;
    env_path?: string[];
}
export interface MagpieCliConfig {
    /** magpie 网关地址，例如 http://nas.tsing.cc:3425（不带末尾斜杠）。 */
    server?: string;
    /** 网关密钥。建议用 MAGPIE_GATEWAY_KEY 环境变量而非写入此文件（--save-key 才落盘）。 */
    key?: string;
    keychain?: boolean;
    /** 默认模型（路由）：sync 时一并写入各 agent 的默认模型键。 */
    model?: string;
    agents?: Record<string, AgentOverride>;
    backup?: {
        keep?: number;
    };
    /** 默认：providers 开、mcp 关（MCP hub 同步后续再考虑时用 --mcp 或配置打开）。 */
    sync?: {
        providers?: boolean;
        mcp?: boolean;
    };
}
export declare const DEFAULT_BACKUP_KEEP = 30;
export declare function loadConfig(env: NodeJS.ProcessEnv): Promise<{
    config: MagpieCliConfig;
    file: string;
    existed: boolean;
}>;
export declare function saveConfig(config: MagpieCliConfig, file: string): Promise<void>;
export interface ResolvedSettings {
    server: string;
    key: string;
    /** 值来源：flag > 环境变量 > config.json。 */
    keySource: 'flag' | 'env' | 'config' | 'keychain';
    serverSource: 'flag' | 'env' | 'config';
}
/** 归一化 server：去尾斜杠；补 http:// 当只有 host:port。 */
export declare function normalizeServer(raw: string): string;
/**
 * 解析 server 与网关密钥：flag > MAGPIE_SERVER/MAGPIE_GATEWAY_KEY > config.json。
 * 密钥从不打印；错误信息只提示去哪里设置。
 */
export declare function resolveSettings(flags: {
    server?: string;
    key?: string;
}, config: MagpieCliConfig, env: NodeJS.ProcessEnv): ResolvedSettings;
/** 环境变量摘要（doctor/status 用），值打码。 */
export declare function describeEnvSources(env: NodeJS.ProcessEnv): string[];
export declare function cliVersion(): string;
