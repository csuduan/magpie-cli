import { type ParsedArgs } from './util.js';
/** `magpie-cli init`：写入/更新 ~/.magpie-cli/config.json，不做任何 agent 改写。 */
export declare function runInit(env: NodeJS.ProcessEnv, args: ParsedArgs): Promise<number>;
