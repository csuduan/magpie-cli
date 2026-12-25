export declare function sha256(data: string | Buffer): string;
export declare function randomId(bytes?: number): string;
/** 按路径取值；路径中任何一段不是对象/数组时返回 undefined。 */
export declare function getByPath(value: unknown, segments: readonly (string | number)[]): unknown;
/** 稳定序列化：键排序，用于哈希比较，与文件原有顺序无关。 */
export declare function stableStringify(value: unknown): string;
export declare function canonicalHash(value: unknown): string;
export declare function canonicalEqual(a: unknown, b: unknown): boolean;
