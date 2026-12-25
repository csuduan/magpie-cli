import { type Plan } from '../plan.js';
import { type ParsedArgs } from './util.js';
import type { MagpieCliConfig } from '../config.js';
export declare function applyPreview(env: NodeJS.ProcessEnv, args: ParsedArgs, config: MagpieCliConfig, plan: Plan, reason: string): Promise<number>;
export declare function runSync(env: NodeJS.ProcessEnv, args: ParsedArgs, useModel?: string): Promise<number>;
