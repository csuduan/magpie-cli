export type ProbeStatus = 'ok' | 'unauthorized' | 'router-off' | 'server-error' | 'unreachable' | 'protocol-error';
export interface ProbeResult {
    status: ProbeStatus;
    toolCount?: number;
    tools?: string[];
    instructions?: string;
    /** 人类可读的补充说明（已脱敏）。 */
    detail?: string;
}
/** 探测 hub：<gateway>/mcp/magpie/hub/<agent>。 */
export declare function probeHub(url: string, key: string, timeoutMs?: number): Promise<ProbeResult>;
/** 从 hub instructions 里摘出“未授予该调用方”的工具行（服务端 Library 里没勾的）。 */
export declare function extractWithheldTools(instructions: string | undefined): string[];
