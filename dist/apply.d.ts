import type { PlanOp, Plan } from './plan.js';
/** 校验某个 op 落盘后的文件内容确实与计划一致。 */
export declare function verifyOp(op: PlanOp): Promise<void>;
export interface ApplyOutcome {
    applied: PlanOp[];
    kept: number;
    backupId?: string;
}
/**
 * 应用计划。op 应用前会复查文件未被第三方改动（与计划时不一致则中止）。
 * 任何写入或校验失败：从本次备份恢复全部文件后抛出（exit 3）。
 */
export declare function applyPlan(env: NodeJS.ProcessEnv, plan: Plan, reason: string, persist?: boolean): Promise<ApplyOutcome>;
/** 把已应用的写入记入 state.json；删除类操作清除对应记录。 */
export declare function recordApplied(env: NodeJS.ProcessEnv, applied: PlanOp[], backupId: string | undefined): Promise<void>;
