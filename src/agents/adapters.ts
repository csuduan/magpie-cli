/**
 * agent 适配器：描述每个本地 coding agent 的配置文件位置与条目形状。
 * 内置七个（claude-code / opencode / codex / gemini / pi / dsh / hermes），
 * config.json 里的 agents.<id> 覆盖项可改路径/形状，或定义全新 agent。
 */
import * as path from 'node:path';
import type { AgentOverride } from '../config.js';
import { expandHome, fileExists } from '../fsx.js';
import type { EntryShape } from './shapes.js';

export type FileFormat = 'json' | 'jsonc' | 'toml' | 'yaml';

/** 文件 + 格式 + 条目所在路径（[] = 根）。 */
export interface FileRef {
  file: string;
  format: FileFormat;
  /** JSON：对象路径；TOML：表路径（[] = 根表）；YAML：映射路径（[] = 根）。 */
  path: string[];
}

/**
 * provider 接入目标。
 * - value：路径处的整个值是 magpie 条目（JSONC 整块写入，例如自定义 Agent）；
 * - table：路径处的映射按键合并（TOML 表 / YAML 映射 / JSON 对象根）。
 */
export interface ProviderTarget extends FileRef {
  mode: 'value' | 'table';
  /** 默认模型键的落点；缺省与 provider 同文件同格式。 */
  model?: FileRef;
}

export interface McpTarget {
  file: string;
  format: FileFormat;
  /** JSON：条目对象路径；TOML：表路径。 */
  path: string[];
  shape?: EntryShape;
}

export interface EnvTarget {
  file: string;
  /** env 对象所在路径，例如 ["env"]。 */
  envPath: string[];
}

export interface AgentAdapter {
  id: string;
  label: string;
  /** 本机是否检测到该 agent 的痕迹（目录/配置文件存在）。 */
  detected: boolean;
  mcp?: McpTarget;
  provider?: ProviderTarget;
  env?: EnvTarget;
  /** 覆盖项里的开关；false = 跳过。 */
  enabled?: boolean;
}

export function inferFormat(file: string): FileFormat {
  const lower = file.toLowerCase();
  if (lower.endsWith('.toml')) return 'toml';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.jsonc')) return 'jsonc';
  return 'json';
}

function envDir(env: NodeJS.ProcessEnv, varName: string, fallback: string): string {
  const custom = env[varName];
  if (custom !== undefined && custom.trim() !== '') return expandHome(custom.trim());
  return fallback;
}

function claudePaths(env: NodeJS.ProcessEnv): { configDir: string; mcpFile: string; settingsFile: string } {
  const custom = env['CLAUDE_CONFIG_DIR'];
  if (custom !== undefined && custom.trim() !== '') {
    const dir = expandHome(custom.trim());
    return { configDir: dir, mcpFile: path.join(dir, '.claude.json'), settingsFile: path.join(dir, 'settings.json') };
  }
  const home = expandHome(env['HOME'] ?? '~');
  const dir = path.join(home, '.claude');
  return { configDir: dir, mcpFile: path.join(home, '.claude.json'), settingsFile: path.join(dir, 'settings.json') };
}

function xdgConfigDir(env: NodeJS.ProcessEnv): string {
  const xdg = env['XDG_CONFIG_HOME'];
  if (xdg !== undefined && xdg.trim() !== '') return expandHome(xdg.trim());
  return path.join(expandHome(env['HOME'] ?? '~'), '.config');
}

export function builtinAdapters(env: NodeJS.ProcessEnv): AgentAdapter[] {
  const home = expandHome(env['HOME'] ?? '~');

  const claude = claudePaths(env);
  const claudeAdapter: AgentAdapter = {
    id: 'claude-code',
    label: 'Claude Code',
    detected: fileExists(claude.mcpFile) || fileExists(claude.settingsFile) || fileExists(claude.configDir),
    mcp: { file: claude.mcpFile, format: 'json', path: ['mcpServers', 'magpie'], shape: 'claude' },
    env: { file: claude.settingsFile, envPath: ['env'] },
  };

  const opencodeDir = path.join(xdgConfigDir(env), 'opencode');
  const ocJson = path.join(opencodeDir, 'opencode.json');
  const ocJsonc = path.join(opencodeDir, 'opencode.jsonc');
  const ocFile = fileExists(ocJson) ? ocJson : fileExists(ocJsonc) ? ocJsonc : ocJson;
  const opencodeAdapter: AgentAdapter = {
    id: 'opencode',
    label: 'OpenCode',
    detected: fileExists(opencodeDir),
    mcp: { file: ocFile, format: inferFormat(ocFile), path: ['mcp', 'magpie'], shape: 'opencode' },
    provider: { file: ocFile, format: inferFormat(ocFile), path: ['provider', 'magpie'], mode: 'table' },
  };

  const codexHome = envDir(env, 'CODEX_HOME', path.join(home, '.codex'));
  const codexAdapter: AgentAdapter = {
    id: 'codex',
    label: 'Codex CLI',
    detected: fileExists(codexHome) || fileExists(path.join(codexHome, 'config.toml')),
    mcp: { file: path.join(codexHome, 'config.toml'), format: 'toml', path: ['mcp_servers', 'magpie'] },
    provider: {
      file: path.join(codexHome, 'config.toml'),
      format: 'toml',
      path: ['model_providers', 'magpie'],
      mode: 'table',
      model: { file: path.join(codexHome, 'config.toml'), format: 'toml', path: [] },
    },
  };

  const geminiDir = path.join(home, '.gemini');
  const geminiAdapter: AgentAdapter = {
    id: 'gemini',
    label: 'Gemini CLI',
    detected: fileExists(geminiDir) || fileExists(path.join(geminiDir, 'settings.json')),
    mcp: { file: path.join(geminiDir, 'settings.json'), format: 'json', path: ['mcpServers', 'magpie'], shape: 'gemini' },
  };

  // pi（badlogic/pi-mono）：模型 provider 写 models.json（允许 JSONC），路由写 settings.json
  const piDir = envDir(env, 'PI_CODING_AGENT_DIR', path.join(home, '.pi', 'agent'));
  const piAdapter: AgentAdapter = {
    id: 'pi',
    label: 'pi',
    detected: fileExists(piDir),
    provider: {
      file: path.join(piDir, 'models.json'),
      format: 'jsonc',
      path: ['providers', 'magpie'],
      mode: 'table',
      model: { file: path.join(piDir, 'settings.json'), format: 'jsonc', path: [] },
    },
  };

  // dsh（DeepSeek Harness）：settings.yaml 热重载，llm-pi-ai 命名空间 + agent-default-model 路由
  const dshHome = envDir(env, 'DSH_HOME', path.join(home, '.dsh'));
  const dshSettings = path.join(dshHome, 'settings.yaml');
  const dshAdapter: AgentAdapter = {
    id: 'dsh',
    label: 'DeepSeek Harness (dsh)',
    detected: fileExists(dshHome) || fileExists(dshSettings),
    provider: {
      file: dshSettings,
      format: 'yaml',
      path: ['llm-pi-ai', 'providers', 'magpie'],
      mode: 'table',
      model: { file: dshSettings, format: 'yaml', path: ['agent-default-model'] },
    },
  };

  // Hermes Agent（NousResearch）：config.yaml 的 providers.<id> + model 路由
  const hermesHome = envDir(env, 'HERMES_HOME', path.join(home, '.hermes'));
  const hermesConfig = path.join(hermesHome, 'config.yaml');
  const hermesAdapter: AgentAdapter = {
    id: 'hermes',
    label: 'Hermes Agent',
    detected: fileExists(hermesHome) || fileExists(hermesConfig),
    provider: {
      file: hermesConfig,
      format: 'yaml',
      path: ['providers', 'magpie'],
      mode: 'table',
      model: { file: hermesConfig, format: 'yaml', path: ['model'] },
    },
  };

  return [claudeAdapter, opencodeAdapter, codexAdapter, geminiAdapter, piAdapter, dshAdapter, hermesAdapter];
}

/** 把用户的 agents.<id> 覆盖项合并进适配器（可改内置，也可新增）。 */
export function collectAdapters(env: NodeJS.ProcessEnv, overrides: Record<string, AgentOverride> | undefined): AgentAdapter[] {
  const byId = new Map<string, AgentAdapter>();
  for (const a of builtinAdapters(env)) byId.set(a.id, a);

  for (const [id, ov] of Object.entries(overrides ?? {})) {
    const builtin = byId.get(id);
    if (builtin !== undefined) {
      if (ov.file !== undefined) {
        if (builtin.mcp !== undefined) {
          builtin.mcp = {
            file: expandHome(ov.file),
            format: ov.format ?? inferFormat(ov.file),
            path: ov.path ?? builtin.mcp?.path ?? ['mcpServers', 'magpie'],
            shape: ov.shape ?? builtin.mcp?.shape ?? 'claude',
          };
        }
        if (builtin.provider !== undefined) {
          const shared = builtin.provider.model?.file === builtin.provider.file;
          builtin.provider = {
            ...builtin.provider,
            file: expandHome(ov.file),
            format: ov.format ?? inferFormat(ov.file),
          };
          if (builtin.provider.model !== undefined && shared) {
            builtin.provider.model = { ...builtin.provider.model, file: expandHome(ov.file), format: builtin.provider.format };
          }
        }
      } else if (builtin.mcp !== undefined) {
        if (ov.format !== undefined) builtin.mcp.format = ov.format;
        if (ov.path !== undefined) builtin.mcp.path = ov.path;
        if (ov.shape !== undefined) builtin.mcp.shape = ov.shape;
      }
      if (ov.env_file !== undefined) {
        builtin.env = { file: expandHome(ov.env_file), envPath: ov.env_path ?? ['env'] };
      }
      if (ov.file !== undefined || ov.env_file !== undefined) {
        builtin.detected = [builtin.provider, builtin.mcp, builtin.env].some(t => t && fileExists(t.file));
      }
      if (ov.enabled !== undefined) builtin.enabled = ov.enabled;
    } else {
      if (ov.file === undefined) continue; // 自定义 agent 必须给 file，配置校验时提示
      const file = expandHome(ov.file);
      const format = ov.format ?? inferFormat(file);
      const adapter: AgentAdapter = {
        id,
        label: id,
        detected: fileExists(file),
        mcp: {
          file,
          format,
          path: ov.path ?? ['mcpServers', 'magpie'],
          shape: ov.shape ?? 'claude',
        },
        // 自定义 agent 的 provider 形状跟随格式：JSON(C) 走 OpenCode 形状（整块值），
        // TOML 走 Codex 形状（表按键合并），YAML 走 providers.magpie 映射（hermes 形状）。
        provider: providerTargetForCustom(file, format),
      };
      if (ov.env_file !== undefined) {
        adapter.env = { file: expandHome(ov.env_file), envPath: ov.env_path ?? ['env'] };
      }
      if (ov.enabled !== undefined) adapter.enabled = ov.enabled;
      byId.set(id, adapter);
    }
  }

  return [...byId.values()];
}

function providerTargetForCustom(file: string, format: FileFormat): ProviderTarget {
  if (format === 'toml') {
    return { file, format, path: ['model_providers', 'magpie'], mode: 'table' };
  }
  if (format === 'yaml') {
    return { file, format, path: ['providers', 'magpie'], mode: 'table' };
  }
  return { file, format, path: ['provider', 'magpie'], mode: 'value' };
}

export function adapterEnabled(a: AgentAdapter): boolean {
  return a.enabled !== false;
}
