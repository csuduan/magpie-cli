export declare class JsoncEditError extends Error {
    constructor(message: string);
}
export interface JsoncEditResult {
    text: string;
    changed: boolean;
}
type Path = readonly string[];
/** 读取指定路径的值（不存在返回 undefined）。 */
export declare function getJsoncValue(text: string, path: Path): unknown;
/** 设置/覆盖指定路径的值，最小化改动。文件为空时生成 2 空格缩进的 JSON。 */
export declare function setJsoncValue(text: string, path: Path, value: unknown): JsoncEditResult;
/** 删除指定路径的属性；不存在时原样返回。 */
export declare function removeJsoncValue(text: string, path: Path): JsoncEditResult;
/** 读取指定路径处的对象键值表（浅拷贝）；不存在或不是对象返回 undefined。 */
export declare function getJsoncTable(text: string, path: Path): Record<string, unknown> | undefined;
/** 向指定路径的对象合并若干键值（merge 语义：只动列出的键）。空文件时在路径处生成。 */
export declare function setJsoncEntries(text: string, path: Path, entries: Record<string, unknown>): JsoncEditResult;
/** 从指定路径的对象里删除若干键；键不存在时原样返回。 */
export declare function removeJsoncEntries(text: string, path: Path, keys: string[]): JsoncEditResult;
/** 删除指定路径处的整个属性（与 removeJsoncValue 相同；别名留作语义一致的表模式入口）。 */
export declare function removeJsoncTable(text: string, path: Path): JsoncEditResult;
export {};
