/**
 * provider / 路由形状构建器：把“远程 magpie 网关”包装成各 agent
 * 认识的 provider 配置。与官方 magpie 本地聚合代理不同，magpie-cli
 * 直连远程网关：模型 id 使用远程原样 id（如 group/smart-glm[1m]），
 * 不加网关名前缀。
 */
export declare const OPENCODE_PROVIDER_ID = "magpie";
export declare const CODEX_PROVIDER_ID = "magpie";
/** OpenAI 兼容端点基础路径（opencode/codex 的 baseURL 以 /v1 结尾）。 */
export declare function openAiBase(server: string): string;
/** OpenCode：provider.<id> 块。models 来自远程 /v1/models。 */
export declare function buildOpencodeProvider(server: string, key: string, models: string[]): Record<string, unknown>;
/** OpenCode：默认模型值（顶层 `model` 键的标量，provider 前缀形式）。 */
export declare function buildOpencodeModelValue(model: string): string;
/** Codex：[model_providers.<id>] 表内容。key 通过 env_key 让 codex 自取。 */
export declare function buildCodexProvider(server: string, opts?: {
    envKey?: string;
    wireApi?: string;
}): Record<string, unknown>;
/** Codex：默认模型键（顶层标量）。 */
export declare function buildCodexModelKeys(model: string): Record<string, unknown>;
export declare const PI_PROVIDER_ID = "magpie";
export declare const PI_API = "openai-completions";
/**
 * pi：models.json 的 providers.<id> 表（按键合并）。apiKey 支持 `$ENV`/`${ENV}`
 * 插值（pi 在加载模型时从进程环境解析），密钥不落盘。
 */
/** @param apiKey 省略时写 $MAGPIE_GATEWAY_KEY 引用；显式传入则明文落盘（文件权限 0600 兜底）。 */
export declare function buildPiProvider(server: string, models: string[], apiKey?: string): Record<string, unknown>;
/** pi：settings.json 根表键（defaultProvider + defaultModel）。 */
export declare function buildPiModelKeys(model: string): Record<string, unknown>;
export declare const DSH_PROVIDER_ID = "magpie";
export declare const DSH_API = "openai-completions";
/**
 * dsh：settings.yaml 的 llm-pi-ai.providers.<route> 档案。apiKeyEnv 是
 * 凭据引用（dsh 每次请求时解析该环境变量），手写路由必须带 api + baseURL
 * + 非空 models 列表。
 */
export declare function buildDshProvider(server: string, models: string[]): Record<string, unknown>;
/** dsh：agent-default-model 段的 provider/model 键（同段其余键如 reasoningEffort 原样保留）。 */
export declare function buildDshModelKeys(model: string): Record<string, unknown>;
export declare const HERMES_PROVIDER_ID = "magpie";
/**
 * hermes：config.yaml 的 providers.<name>（具名自定义 provider）。
 * hermes 会从 {base_url}/models 拉取实时模型列表，无需本地 models 清单；
 * key_env 指定凭据环境变量名（校验为合法变量名，密钥不落盘）。
 */
export declare function buildHermesProvider(server: string): Record<string, unknown>;
/** hermes：model 段的 provider/default 键（显式 provider 使斜杠形模型 id 原样透传）。 */
export declare function buildHermesModelKeys(model: string): Record<string, unknown>;
/** Claude Code：模型档位 env 键。官方做法是全部档位同值；--model-only 只写主键。 */
export declare const CLAUDE_MODEL_ENV_KEYS: readonly ["ANTHROPIC_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL"];
export declare function buildClaudeModelKeys(model: string, opts?: {
    modelOnly?: boolean;
}): Record<string, string>;
