import { type ParsedArgs } from './util.js';
/** 模型还原完全离线；与整文件 restore 和 MCP 管理分开。 */
export declare function runUnlink(env: NodeJS.ProcessEnv, args: ParsedArgs): Promise<number>;
