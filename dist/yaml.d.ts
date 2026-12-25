export declare class YamlEditError extends Error {
    constructor(message: string);
}
export interface YamlEditResult {
    text: string;
    changed: boolean;
}
type Path = readonly string[];
/** 读取指定路径的映射（键值表）；不存在或不是映射返回 undefined。 */
export declare function getYamlTable(text: string, path: Path): Record<string, unknown> | undefined;
/**
 * 向指定路径的映射合并若干键值（merge 语义：只动列出的键，其余原样）。
 * 中间层缺失时创建；踩到 flow/别名/标量等抛 YamlEditError。空文件（或纯注释）
 * 直接生成新文档。
 */
export declare function setYamlEntries(text: string, path: Path, entries: Record<string, unknown>): YamlEditResult;
/**
 * 删除指定映射里的若干键。目标映射因此清空时，连带把路径上随之变空的
 * 祖先映射一并摘除（根层键也摘，但根映射本身保留）。
 */
export declare function removeYamlEntries(text: string, path: Path, keys: string[]): YamlEditResult;
/**
 * 删除指定路径的整个映射（pair 及其内容）。映射因此清空的祖先连带摘除。
 * 目标不存在时原样返回。
 */
export declare function removeYamlTable(text: string, path: Path): YamlEditResult;
export {};
