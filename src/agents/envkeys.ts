/** Claude Code 模型网关 env 键（写入 ~/.claude/settings.json 的 env 对象）。 */

export const CLAUDE_BASE_URL_KEY = 'ANTHROPIC_BASE_URL';
export const CLAUDE_AUTH_TOKEN_KEY = 'ANTHROPIC_AUTH_TOKEN';
export const CLAUDE_MODEL_KEY = 'ANTHROPIC_MODEL';

export function buildClaudeEnvKeys(server: string, key: string): Record<string, string> {
  return {
    [CLAUDE_BASE_URL_KEY]: server,
    [CLAUDE_AUTH_TOKEN_KEY]: key,
  };
}

/**
 * 第三方路由残留的模型覆盖键：会声明/改名 Claude Code 内建档位，污染 /model 列表，
 * 并把档位解析引向网关不提供的模型。接入网关时顺带清空（预览可见，恢复接入前配置可还原）。
 * `ANTHROPIC_DEFAULT_FABLE_MODEL` 属于 magpie-cli 未托管的档位键，同类处理。
 */
const FOREIGN_MODEL_OVERRIDE =
  /^(CLAUDE_CODE_MODEL_CAPABILITIES|ANTHROPIC_DEFAULT_FABLE_MODEL|ANTHROPIC_[A-Z_]+_MODEL_NAME)$/;

export function isForeignClaudeEnvKey(key: string): boolean {
  return FOREIGN_MODEL_OVERRIDE.test(key);
}

/** 扫描 env 对象中实际存在的外来覆盖键。 */
export function foreignClaudeEnvKeys(envTable: Record<string, unknown> | undefined): string[] {
  return envTable ? Object.keys(envTable).filter(isForeignClaudeEnvKey) : [];
}
