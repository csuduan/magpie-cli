export declare function expandHome(p: string): string;
export declare function displayPath(p: string): string;
export interface ExistingFile {
    content: string;
    /** stat.mode 低位权限位，例如 0o644。 */
    mode: number;
    absolutePath: string;
}
/** 读取文件（UTF-8）；不存在时返回 undefined，其他 I/O 错误照常抛出。 */
export declare function readFileIfExists(file: string): Promise<ExistingFile | undefined>;
export declare function fileExists(file: string): boolean;
export declare function isDirectory(dir: string): boolean;
/**
 * 原子写文件：同目录临时文件 + fsync + rename。
 * 临时文件名带 pid 与随机后缀，避免并发冲突。
 */
export declare function atomicWrite(file: string, content: string, mode?: number): Promise<void>;
export interface LockHandle {
    release(): Promise<void>;
}
/**
 * 简单目录锁：mkdir 独占创建；超过 staleMs 视为残留锁并接管。
 * 供 backup/state 等写操作串行化，避免两台进程互相踩踏。
 */
export declare function withLock<T>(lockDir: string, staleMs: number, fn: () => Promise<T>): Promise<T>;
export declare function sleep(ms: number): Promise<void>;
/** 深度删除空目录链（用于 restore 清理已不存在文件的空父目录，最多到 stopAt）。 */
export declare function removeEmptyDirsUpTo(dir: string, stopAt: string): Promise<void>;
