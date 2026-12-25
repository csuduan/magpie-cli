/** Claude Code 模型网关 env 键（写入 ~/.claude/settings.json 的 env 对象）。 */
export declare const CLAUDE_BASE_URL_KEY = "ANTHROPIC_BASE_URL";
export declare const CLAUDE_AUTH_TOKEN_KEY = "ANTHROPIC_AUTH_TOKEN";
export declare const CLAUDE_MODEL_KEY = "ANTHROPIC_MODEL";
export declare function buildClaudeEnvKeys(server: string, key: string): Record<string, string>;
export declare function isForeignClaudeEnvKey(key: string): boolean;
/** 扫描 env 对象中实际存在的外来覆盖键。 */
export declare function foreignClaudeEnvKeys(envTable: Record<string, unknown> | undefined): string[];
