import type { AgentOverride } from '../config.js';
import type { EntryShape } from './shapes.js';
export type FileFormat = 'json' | 'jsonc' | 'toml' | 'yaml';
/** 文件 + 格式 + 条目所在路径（[] = 根）。 */
export interface FileRef {
    file: string;
    format: FileFormat;
    /** JSON：对象路径；TOML：表路径（[] = 根表）；YAML：映射路径（[] = 根）。 */
    path: string[];
}
/**
 * provider 接入目标。
 * - value：路径处的整个值是 magpie 条目（JSONC 整块写入，例如自定义 Agent）；
 * - table：路径处的映射按键合并（TOML 表 / YAML 映射 / JSON 对象根）。
 */
export interface ProviderTarget extends FileRef {
    mode: 'value' | 'table';
    /** 默认模型键的落点；缺省与 provider 同文件同格式。 */
    model?: FileRef;
}
export interface McpTarget {
    file: string;
    format: FileFormat;
    /** JSON：条目对象路径；TOML：表路径。 */
    path: string[];
    shape?: EntryShape;
}
export interface EnvTarget {
    file: string;
    /** env 对象所在路径，例如 ["env"]。 */
    envPath: string[];
}
export interface AgentAdapter {
    id: string;
    label: string;
    /** 本机是否检测到该 agent 的痕迹（目录/配置文件存在）。 */
    detected: boolean;
    mcp?: McpTarget;
    provider?: ProviderTarget;
    env?: EnvTarget;
    /** 覆盖项里的开关；false = 跳过。 */
    enabled?: boolean;
}
export declare function inferFormat(file: string): FileFormat;
export declare function builtinAdapters(env: NodeJS.ProcessEnv): AgentAdapter[];
/** 把用户的 agents.<id> 覆盖项合并进适配器（可改内置，也可新增）。 */
export declare function collectAdapters(env: NodeJS.ProcessEnv, overrides: Record<string, AgentOverride> | undefined): AgentAdapter[];
export declare function adapterEnabled(a: AgentAdapter): boolean;
