import * as path from 'node:path';
import { expandHome, readFileIfExists, atomicWrite } from './fsx.js';
import { CliError } from './ui.js';
import { VERSION } from './version.js';

/** CLI 自身状态目录（可用 MAGPIE_CLI_HOME 覆盖，测试用）。 */
export function cliHome(env: NodeJS.ProcessEnv): string {
  const v = env['MAGPIE_CLI_HOME'];
  if (v !== undefined && v.trim() !== '') return expandHome(v.trim());
  return path.join(env['HOME'] && env['HOME'].trim() !== '' ? env['HOME'] : '', '.magpie-cli');
}

export function configFileOf(env: NodeJS.ProcessEnv): string {
  return path.join(cliHome(env), 'config.json');
}

export function stateFileOf(env: NodeJS.ProcessEnv): string {
  return path.join(cliHome(env), 'state.json');
}

export function backupsDirOf(env: NodeJS.ProcessEnv): string {
  return path.join(cliHome(env), 'backups');
}

/** agent 覆盖项：内置 agent 可覆盖开关/路径；也可用来自定义全新 agent。 */
export interface AgentOverride {
  /** false = 跳过该 agent */
  enabled?: boolean;
  /** 自定义 agent：配置文件路径（支持 ~）。 */
  file?: string;
  /** 文件格式；缺省按扩展名推断（.toml→toml，.yaml/.yml→yaml，.jsonc→jsonc，其余 json）。 */
  format?: 'json' | 'jsonc' | 'toml' | 'yaml';
  /** MCP 条目所在对象路径，例如 ["mcpServers","magpie"] 或 TOML 表 ["mcp_servers","magpie"]。 */
  path?: string[];
  /** 条目形状：claude（type:http）| opencode（type:remote+enabled）| gemini（httpUrl）。 */
  shape?: 'claude' | 'opencode' | 'gemini';
  /** 可选：模型网关 env 写入目标（JSON 文件 + env 对象路径）。 */
  env_file?: string;
  env_path?: string[];
}

export interface MagpieCliConfig {
  /** magpie 网关地址，例如 http://magpie.example.com:3425（不带末尾斜杠）。 */
  server?: string;
  /** 网关密钥。建议用 MAGPIE_GATEWAY_KEY 环境变量而非写入此文件（--save-key 才落盘）。 */
  key?: string;
  keychain?: boolean;
  /** 默认模型（路由）：sync 时一并写入各 agent 的默认模型键。 */
  model?: string;
  agents?: Record<string, AgentOverride>;
  backup?: { keep?: number };
  /** 默认：providers 开、mcp 关（MCP hub 同步后续再考虑时用 --mcp 或配置打开）。 */
  sync?: { providers?: boolean; mcp?: boolean };
}

export const DEFAULT_BACKUP_KEEP = 30;

export async function loadConfig(env: NodeJS.ProcessEnv): Promise<{ config: MagpieCliConfig; file: string; existed: boolean }> {
  const file = configFileOf(env);
  const found = await readFileIfExists(file);
  if (found === undefined) return { config: {}, file, existed: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(found.content);
  } catch (err) {
    throw new CliError(`配置文件无法解析（${file}）：${err instanceof Error ? err.message : String(err)}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CliError(`配置文件格式不正确（${file}）：应为 JSON 对象。`);
  }
  return { config: parsed as MagpieCliConfig, file, existed: true };
}

export async function saveConfig(config: MagpieCliConfig, file: string): Promise<void> {
  await atomicWrite(file, JSON.stringify(config, null, 2) + '\n');
}

export interface ResolvedSettings {
  server: string;
  key: string;
  /** 值来源：flag > 环境变量 > config.json。 */
  keySource: 'flag' | 'env' | 'config' | 'keychain';
  serverSource: 'flag' | 'env' | 'config';
}

/** 归一化 server：去尾斜杠；补 http:// 当只有 host:port。 */
export function normalizeServer(raw: string): string {
  let s = raw.trim().replace(/\/+$/, '');
  if (s === '') throw new CliError('server 地址不能为空');
  if (!/^https?:\/\//.test(s)) {
    if (/^[^/]+:\d+(\/|$)/.test(s) || !s.includes('/')) s = `http://${s}`;
    else throw new CliError(`server 地址不合法（应为 http(s)://host[:port]，不能包含凭据、查询参数或片段）`);
  }
  try {
    const u = new URL(s);
    if (u.username || u.password || u.search || u.hash || !['http:', 'https:'].includes(u.protocol)) throw new Error('invalid');
    return s;
  } catch {
    throw new CliError(`server 地址不合法（应为 http(s)://host[:port]，不能包含凭据、查询参数或片段）`);
  }
}

/**
 * 解析 server 与网关密钥：flag > MAGPIE_SERVER/MAGPIE_GATEWAY_KEY > config.json。
 * 密钥从不打印；错误信息只提示去哪里设置。
 */
export function resolveSettings(flags: { server?: string; key?: string }, config: MagpieCliConfig, env: NodeJS.ProcessEnv): ResolvedSettings {
  let server = '';
  let serverSource: ResolvedSettings['serverSource'] = 'config';
  if (flags.server !== undefined && flags.server.trim() !== '') {
    server = normalizeServer(flags.server);
    serverSource = 'flag';
  } else if (env['MAGPIE_SERVER'] !== undefined && env['MAGPIE_SERVER'].trim() !== '') {
    server = normalizeServer(env['MAGPIE_SERVER']);
    serverSource = 'env';
  } else if (config.server !== undefined && config.server.trim() !== '') {
    server = normalizeServer(config.server);
    serverSource = 'config';
  } else {
    throw new CliError(
      '尚未配置 magpie 网关地址。请运行 `magpie-cli init --server <地址>`，' +
        '或设置 MAGPIE_SERVER 环境变量，或在配置文件中写入 {"server": "..."}。',
    );
  }

  let key = '';
  let keySource: ResolvedSettings['keySource'] = 'config';
  if (flags.key !== undefined && flags.key.trim() !== '') {
    key = flags.key.trim();
    keySource = 'flag';
  } else if (env['MAGPIE_GATEWAY_KEY'] !== undefined && env['MAGPIE_GATEWAY_KEY'].trim() !== '') {
    key = env['MAGPIE_GATEWAY_KEY'].trim();
    keySource = 'env';
  } else if (config.key !== undefined && config.key.trim() !== '' && config.server !== undefined && normalizeServer(config.server) === server) {
    key = config.key.trim();
    keySource = 'config';
  } else {
    throw new CliError(
      '尚未配置网关密钥。请设置 MAGPIE_GATEWAY_KEY 环境变量（推荐，可写入 shell profile），' +
        '或 通过 `magpie-cli` 的交互向导设置凭据。',
    );
  }

  return { server, key, keySource, serverSource };
}

/** 环境变量摘要（doctor/status 用），值打码。 */
export function describeEnvSources(env: NodeJS.ProcessEnv): string[] {
  const lines: string[] = [];
  if (env['MAGPIE_SERVER'] !== undefined) lines.push(`MAGPIE_SERVER=${env['MAGPIE_SERVER']}`);
  if (env['MAGPIE_GATEWAY_KEY'] !== undefined) lines.push('MAGPIE_GATEWAY_KEY=(已设置)');
  if (lines.length === 0) lines.push('(无相关环境变量)');
  return lines;
}

export function cliVersion(): string {
  return VERSION;
}
