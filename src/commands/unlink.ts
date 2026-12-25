import { loadConfig } from '../config.js';
import { prepareReset, selectAgent } from '../management.js';
import { parseAgentList, type ParsedArgs } from './util.js';
import { applyPreview } from './sync.js';

/** 模型还原完全离线；与整文件 restore 和 MCP 管理分开。 */
export async function runUnlink(env: NodeJS.ProcessEnv, args: ParsedArgs): Promise<number> {
  const { config } = await loadConfig(env);
  const agent = selectAgent(env, config, parseAgentList(args));
  const mode = args.flags.original ? 'original' : 'default';
  const plan = await prepareReset(env, config, agent, mode, args.flags.force === true);
  return applyPreview(env, args, config, plan, `${agent.id} reset ${mode}`);
}
