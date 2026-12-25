/** 统一退出码：0 成功；1 一般错误；2 用法错误；3 存在冲突/应用失败已回滚。 */
export declare const EXIT: {
    readonly ok: 0;
    readonly error: 1;
    readonly usage: 2;
    readonly conflict: 3;
};
export declare class CliError extends Error {
    readonly exitCode: number;
    constructor(message: string, exitCode?: number);
}
export declare function usageError(message: string): CliError;
export declare function conflictError(message: string): CliError;
export declare function say(text?: string): void;
export declare function warn(text: string): void;
export declare function fail(text: string): void;
export declare function succeed(text: string): void;
/**
 * 将疑似敏感的字符串打码：保留首尾各 2 个字符（若长度允许），其余以 * 代替。
 * 任意非空字符串都会被打码，绝不原样输出密钥。
 */
export declare function maskSecret(value: string): string;
/** 掩码形如 "Bearer xxx" / "Bearer xxx" 的鉴权头。 */
export declare function maskAuthHeader(value: unknown): string;
/** 打码一个待写入条目，供预览输出。仅按键名判断，密钥永不完整出现。 */
export declare function maskValueTree(value: unknown, keyHint?: string): string;
export interface ConfirmOptions {
    /** 跳过交互直接确认（--yes）。 */
    assumeYes: boolean;
    /** 非交互且未给 --yes 时，是否直接报错（默认 true）。 */
    requireInteractive?: boolean;
}
/** y/n 确认。非 TTY 且未给 --yes 时报错，避免脚本里卡死或误操作。 */
export declare function confirm(question: string, opts: ConfirmOptions): Promise<boolean>;
