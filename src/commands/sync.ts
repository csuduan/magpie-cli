import { formatPlan, type Plan } from '../plan.js';
import { confirm, say, succeed, warn, CliError, EXIT, usageError } from '../ui.js';
import { loadContext, parseAgentList, flagValue, type ParsedArgs } from './util.js';
import { commit, inspectAgent, prepareSync, selectAgent } from '../management.js';
import type { MagpieCliConfig } from '../config.js';

export async function applyPreview(
  env: NodeJS.ProcessEnv,
  args: ParsedArgs,
  config: MagpieCliConfig,
  plan: Plan,
  reason: string,
): Promise<number> {
  say(formatPlan(plan));
  if (plan.conflicts.length) throw new CliError('存在冲突，未修改。请检查预览后决定是否接管。', EXIT.conflict);
  if (!plan.hasChanges) {
    succeed('无需改动。');
    return EXIT.ok;
  }
  if (args.flags['dry-run']) {
    say('(--dry-run) 未做任何修改。');
    return EXIT.ok;
  }
  if (!(await confirm('只应用上述变更（写入前自动备份）？', { assumeYes: args.flags.yes === true }))) {
    say('已取消。');
    return EXIT.ok;
  }
  const result = await commit(env, config, plan, reason);
  succeed(`完成：${reason}；备份 ${result.backupId}。请重启该 Agent 会话。`);
  return EXIT.ok;
}

export async function runSync(env: NodeJS.ProcessEnv, args: ParsedArgs, useModel?: string): Promise<number> {
  const { settings, config } = await loadContext(env, args);
  const includeProviders =
    useModel !== undefined || (!args.flags['no-providers'] && config.sync?.providers !== false);
  const includeMcp = !useModel && !args.flags['no-mcp'] && (args.flags.mcp === true || config.sync?.mcp === true);
  const a = selectAgent(env, config, parseAgentList(args), !includeProviders && includeMcp);
  const current = await inspectAgent(env, a);
  const old = current.snapshot.profile?.preferences;
  const model =
    useModel ?? flagValue(args, 'model') ?? (includeProviders ? (old?.model ?? config.model) : undefined);
  if (!includeProviders && !includeMcp && !model) throw usageError('没有指定需要配置的项目。');
  if (includeProviders && current.local && current.model && !model)
    throw new CliError('当前配置指向本地端点；请用 use <模型> --agent <id> 指定目标模型。');
  const preferences = { ...old, model };
  const picker = flagValue(args, 'model-picker')?.trim();
  if (picker !== undefined) {
    if (a.id !== 'claude-code' || !includeProviders || args.flags['model-only'])
      throw usageError('--model-picker 仅支持 Claude Code 完整同步，不能与 --model-only 或 --no-providers 同用。');
    const ids = picker.split(',').map((id) => id.trim());
    if (ids.includes('')) throw usageError('--model-picker 需要 all 或逗号分隔的模型 ID。');
    preferences.pickerModels = picker === 'all' ? 'all' : [...new Set(ids)];
    delete preferences.modelOnly;
  }
  if (args.flags['literal-key']) {
    if (a.id !== 'pi') throw usageError('--literal-key 仅支持 pi；其余客户端只认启动环境变量。');
    preferences.literalKey = true;
  }
  if (args.flags['model-only']) {
    if (a.id !== 'claude-code' || !model) throw usageError('--model-only 要求选择 Claude Code 并指定模型。');
    preferences.modelOnly = true;
  }
  const plan = await prepareSync(env, config, settings, a, current.snapshot, preferences, {
    includeProviders,
    includeMcp,
    force: args.flags.force === true,
  });
  say(`同步预览：${a.label} · ${settings.server}`);
  if (includeMcp || (includeProviders && (a.env || a.id === 'opencode' || (a.id === 'pi' && preferences.literalKey))))
    warn('目标配置将写入网关密钥；配置和备份权限限制为当前用户。');
  return applyPreview(env, args, config, plan, `${a.id} ${model ? `model=${model}` : 'sync'}`);
}
