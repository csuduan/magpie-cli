export declare class TomlEditError extends Error {
    constructor(message: string);
}
export interface TomlEditResult {
    text: string;
    changed: boolean;
}
/** 解析点分键路径（支持 "basic" 与 'literal' 引号段）。 */
export declare function parseKeyPath(raw: string): string[];
export declare function serializeTomlKey(key: string): string;
/** 序列化 TOML 值：字符串、布尔、数字、扁平对象（内联表）、扁平原语数组。 */
export declare function serializeTomlValue(value: unknown): string;
/** 全文解析（用于读取与校验），返回无 bigint 的表对象。 */
export declare function parseToml(text: string): Record<string, unknown>;
/** 读取指定表的键值表（不存在返回 undefined）。顶层拷贝为普通对象。 */
export declare function getTomlTable(text: string, tablePath: string[]): Record<string, unknown> | undefined;
/**
 * 设置指定表中的若干键值（merge 语义：只动列出的键）。
 * tablePath 为空数组 = 根表（文件头部、任何表头之前的区域）。
 * 表不存在时创建表头与键行；键已存在时原位替换值并保留行尾注释。
 */
export declare function setTomlEntries(text: string, tablePath: string[], entries: Record<string, unknown>): TomlEditResult;
/**
 * 删除指定表中的键（给定 keys）或整表（省略 keys）。
 * tablePath 为空数组 = 根表：只删列出的键（根表不能整表删除）。
 */
export declare function removeTomlEntries(text: string, tablePath: string[], keys?: string[]): TomlEditResult;
/** 删除整个表（表头及其键行，到下一个表头为止）；表不存在时原样返回。 */
export declare function removeTomlTable(text: string, tablePath: string[]): TomlEditResult;
