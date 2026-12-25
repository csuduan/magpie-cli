export interface BackupFileRec {
    /** 原始文件绝对路径。 */
    path: string;
    /** 备份时文件是否存在。 */
    existed: boolean;
    mode: number;
    sha256: string;
    size: number;
    /** blob 文件名（files/ 下的索引）。 */
    blob: string;
}
export interface BackupManifest {
    id: string;
    createdAt: string;
    reason: string;
    magpieCli: string;
    files: BackupFileRec[];
}
export interface PendingBackupFile {
    path: string;
    existed: boolean;
    /** existed=true 时必填。 */
    content?: string;
    mode?: number;
}
export declare function backupDirOf(env: NodeJS.ProcessEnv, id: string): string;
/**
 * 创建备份。blob 先写、manifest 最后写（manifest 的存在即“备份完整”标记）。
 * 每个备份目录以 id 命名，恢复时逐文件字节级还原。
 */
export declare function createBackup(env: NodeJS.ProcessEnv, reason: string, pending: PendingBackupFile[]): Promise<BackupManifest>;
export declare function loadManifest(env: NodeJS.ProcessEnv, id: string): Promise<BackupManifest>;
export interface BackupSummary {
    id: string;
    createdAt: string;
    reason: string;
    fileCount: number;
}
/** 按时间倒序列出完整备份（有 manifest.json 的才算）。 */
export declare function listBackups(env: NodeJS.ProcessEnv): Promise<BackupSummary[]>;
export interface RestoreResult {
    restored: string[];
    removed: string[];
}
/** 恢复备份：existed=true 逐字节还原；existed=false 删除该文件（apply 创建的新文件）。 */
export declare function restoreBackup(env: NodeJS.ProcessEnv, id: string): Promise<RestoreResult>;
/** 只保留最近 keep 份完整备份，返回被删除的 id。 */
export declare function pruneBackups(env: NodeJS.ProcessEnv, keep: number): Promise<string[]>;
