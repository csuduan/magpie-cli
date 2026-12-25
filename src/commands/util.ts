import { credentials } from '../credentials.js';
import { loadConfig, type MagpieCliConfig, type ResolvedSettings } from '../config.js';
import { CliError, usageError } from '../ui.js';

/** cli.ts 解析后的参数。 */
export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

export function flagValue(args: ParsedArgs, name: string): string | undefined {
  const v = args.flags[name];
  return typeof v === 'string' ? v : undefined;
}

export function hasFlag(args: ParsedArgs, name: string): boolean {
  return args.flags[name] === true;
}

/** 解析 --agents a,b,c 逗号列表。 */
export function parseAgentList(args: ParsedArgs): string[] | undefined {
  if (args.flags.agent && args.flags.agents) throw usageError('不能同时使用 --agent 与 --agents');
  const raw = flagValue(args, 'agent') ?? flagValue(args, 'agents');
  if (raw === undefined) return undefined;
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  if (list.length === 0) throw usageError('--agents 需要逗号分隔的 agent id，例如 --agents claude-code,codex');
  return list;
}

export interface LoadedContext {
  config: MagpieCliConfig;
  configFile: string;
  configExisted: boolean;
  settings: ResolvedSettings;
}

export async function loadContext(
  env: NodeJS.ProcessEnv,
  args: ParsedArgs,
): Promise<LoadedContext> {
  const { config, file, existed } = await loadConfig(env);
  const settings = credentials(env, config, { server: flagValue(args, 'server'), key: flagValue(args, 'key') });
  return { config, configFile: file, configExisted: existed, settings };
}

/** 应用成功后的备份保留策略。 */
export function backupKeep(config: MagpieCliConfig): number {
  const keep = config.backup?.keep;
  if (typeof keep === 'number' && Number.isInteger(keep) && keep >= 1) return keep;
  return 30;
}

export function requirePositional(args: ParsedArgs, index: number, what: string): string {
  const v = args.positionals[index];
  if (v === undefined) throw usageError(`缺少参数：${what}`);
  return v;
}

export function unreachable(reason: string): CliError {
  return new CliError(reason, 3);
}
