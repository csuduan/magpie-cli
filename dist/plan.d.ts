/**
 * 规划引擎：对比“本地现状”与“应有状态”，产出 PlanOp 列表。
 * 只读、无副作用；真正落盘在 apply.ts（带备份与回滚）。
 *
 * 四类目标：
 *   provider  —— 把远程网关包装成各 agent 的 provider 条目（models 列表按需来自 /v1/models）
 *   model     —— 路由：默认模型键（claude env 档位 / opencode model / codex / pi / dsh / hermes）
 *   mcp       —— MCP Router hub 条目（可选项，默认关闭）
 *   env       —— claude 的 env 键（网关接入 + 模型档位）
 *
 * 条目写入语义（mode）：
 *   value —— 路径处的整个值就是 magpie 条目（JSONC 整块，如 OpenCode 默认模型）；
 *   table —— 路径处的映射按键合并（TOML 表 / YAML 映射 / JSON 对象，只动 magpie 的键）。
 */
import type { FileFormat, AgentAdapter } from './agents/adapters.js';
import type { MagpieCliConfig, ResolvedSettings } from './config.js';
export type PlanAction = 'create-file' | 'create-entry' | 'update-entry' | 'keep' | 'remove-entry' | 'conflict';
/** provider = 网关接入；model-keys = 路由（默认模型）；mcp-entry = hub 条目；env-keys = claude 的 env 键。 */
export type OpKind = 'provider-entry' | 'model-keys' | 'mcp-entry' | 'env-keys' | 'reset' | 'profile';
export interface PlanOp {
    /** 对应 state.json 的键，例如 "claude-code:env"、"opencode:provider"。 */
    id: string;
    kind: OpKind;
    agent: string;
    agentLabel: string;
    /** 展示用：'provider' | 'model' | 'mcp' | 'env'。 */
    target: string;
    file: string;
    format: FileFormat;
    /** 条目类 op 的写入语义（value = 整值；table = 按键合并）。 */
    mode?: 'value' | 'table';
    action: PlanAction;
    summary: string;
    /** 明细行（敏感值已掩码）。 */
    changes: string[];
    existed: boolean;
    prevContent?: string;
    nextContent?: string;
    /** JSON 路径 / TOML 表路径 / YAML 映射路径（[] = 根）。 */
    entryPath?: string[];
    /** value 模式：路径处的整个值；table 模式：要合并进映射的键值对象。 */
    entryValue?: unknown;
    /** table 模式逐键删除时的键清单（模型键 unlink 用）。 */
    tableKeys?: string[];
    /** env 键：env 对象路径。 */
    envPath?: string[];
    /** env 键：期望值映射；undefined 表示删除该键。 */
    envKeys?: Record<string, string | undefined>;
    conflictReason?: string;
}
export interface Plan {
    ops: PlanOp[];
    conflicts: PlanOp[];
    hasChanges: boolean;
    skipped: {
        id: string;
        label: string;
        reason: string;
    }[];
}
export interface SyncOptions {
    agents?: string[];
    includeMcp?: boolean;
    includeProviders?: boolean;
    /** use 命令：写入默认模型（路由）。 */
    model?: string;
    /** claude 档位：true = 只写 ANTHROPIC_MODEL；false = 全部档位（官方习惯）。 */
    modelOnly?: boolean;
    /** Claude Code /model 候选项；未指定时不接管 modelPicker。 */
    pickerModels?: string[];
    effort?: string;
    /** pi 专用：把网关密钥明文写入 models.json（环境变量不可用时）。 */
    literalKey?: boolean;
    force?: boolean;
}
export interface PlanContextInput {
    env: NodeJS.ProcessEnv;
    config: MagpieCliConfig;
    settings: ResolvedSettings;
    /** 远程 /v1/models 的模型 id 列表（pi/dsh/opencode 的 provider 条目需要）。 */
    gatewayModels?: string[];
}
type EntryMode = 'value' | 'table';
export declare function readTable(text: string, format: FileFormat, path: string[]): Record<string, unknown> | undefined;
export declare function writeTableEntries(text: string, format: FileFormat, path: string[], entries: Record<string, unknown>): string;
export declare function removeTableEntries(text: string, format: FileFormat, path: string[], keys: string[]): string;
export declare function removeTableWhole(text: string, format: FileFormat, path: string[]): string;
interface ProviderSpec {
    /** provider 条目是否需要远程模型列表。 */
    needsModels: boolean;
    build: (settings: ResolvedSettings, models: string[]) => unknown;
    /** 默认模型键目标；undefined = 该 agent 不支持路由键。 */
    model?: {
        path: string[];
        mode: EntryMode;
        build: (model: string) => unknown;
    };
}
export declare function providerSpecFor(adapter: AgentAdapter, spec?: {
    effort?: string;
    literalKey?: boolean;
}): ProviderSpec | undefined;
/** 生成同步计划（sync 与 use 共用）。 */
export declare function planSync(input: PlanContextInput, opts: SyncOptions): Promise<Plan>;
export interface UnlinkOptions {
    modelsOnly?: boolean;
    agents?: string[];
    force?: boolean;
}
/** 生成解除托管（unlink）计划：只删除 magpie-cli 托管的条目。 */
export declare function planUnlink(input: PlanContextInput, opts: UnlinkOptions): Promise<Plan>;
/** 渲染计划为中文预览文本（敏感值已掩码）。 */
export declare function formatPlan(plan: Plan): string;
/** 供 status 命令复用：只读当前状态摘要。 */
export declare function summarizeOp(op: PlanOp): string;
export {};
