/**
 * 规划引擎：对比“本地现状”与“应有状态”，产出 PlanOp 列表。
 * 只读、无副作用；真正落盘在 apply.ts（带备份与回滚）。
 *
 * 四类目标：
 *   provider  —— 把远程网关包装成各 agent 的 provider 条目（models 列表按需来自 /v1/models）
 *   model     —— 路由：默认模型键（claude env 档位 / opencode model / codex / pi / dsh / hermes）
 *   mcp       —— MCP Router hub 条目（可选项，默认关闭）
 *   env       —— claude 的 env 键（网关接入 + 模型档位）
 *
 * 条目写入语义（mode）：
 *   value —— 路径处的整个值就是 magpie 条目（JSONC 整块，如 OpenCode 默认模型）；
 *   table —— 路径处的映射按键合并（TOML 表 / YAML 映射 / JSON 对象，只动 magpie 的键）。
 */
import type { FileFormat, AgentAdapter, FileRef } from './agents/adapters.js';
import { collectAdapters, adapterEnabled } from './agents/adapters.js';
import {
  buildMcpEntry,
  buildCodexTableEntries,
  isSameGatewayHubUrl,
  extractEntryUrl,
} from './agents/shapes.js';
import { buildClaudeEnvKeys, foreignClaudeEnvKeys, isForeignClaudeEnvKey } from './agents/envkeys.js';
import {
  buildOpencodeProvider,
  buildOpencodeModelValue,
  buildCodexProvider,
  buildCodexModelKeys,
  buildClaudeModelKeys,
  buildPiProvider,
  buildPiModelKeys,
  buildDshProvider,
  buildDshModelKeys,
  buildHermesProvider,
  buildHermesModelKeys,
} from './agents/providers.js';
import { getJsoncValue, setJsoncValue, removeJsoncValue, getJsoncTable, setJsoncEntries, removeJsoncEntries, removeJsoncTable } from './jsonc.js';
import { getTomlTable, setTomlEntries, removeTomlTable, removeTomlEntries } from './toml.js';
import { getYamlTable, setYamlEntries, removeYamlEntries, removeYamlTable } from './yaml.js';
import { canonicalHash, canonicalEqual } from './canon.js';
import { readFileIfExists, displayPath } from './fsx.js';
import { maskValueTree, usageError } from './ui.js';
import { readState } from './state.js';
import type { CliState, EntryRecord } from './state.js';
import type { MagpieCliConfig, ResolvedSettings } from './config.js';

export type PlanAction = 'create-file' | 'create-entry' | 'update-entry' | 'keep' | 'remove-entry' | 'conflict';
/** provider = 网关接入；model-keys = 路由（默认模型）；mcp-entry = hub 条目；env-keys = claude 的 env 键。 */
export type OpKind = 'provider-entry' | 'model-keys' | 'mcp-entry' | 'env-keys' | 'reset' | 'profile';

export interface PlanOp {
  /** 对应 state.json 的键，例如 "claude-code:env"、"opencode:provider"。 */
  id: string;
  kind: OpKind;
  agent: string;
  agentLabel: string;
  /** 展示用：'provider' | 'model' | 'mcp' | 'env'。 */
  target: string;
  file: string;
  format: FileFormat;
  /** 条目类 op 的写入语义（value = 整值；table = 按键合并）。 */
  mode?: 'value' | 'table';
  action: PlanAction;
  summary: string;
  /** 明细行（敏感值已掩码）。 */
  changes: string[];
  existed: boolean;
  prevContent?: string;
  nextContent?: string;
  /** JSON 路径 / TOML 表路径 / YAML 映射路径（[] = 根）。 */
  entryPath?: string[];
  /** value 模式：路径处的整个值；table 模式：要合并进映射的键值对象。 */
  entryValue?: unknown;
  /** table 模式逐键删除时的键清单（模型键 unlink 用）。 */
  tableKeys?: string[];
  /** env 键：env 对象路径。 */
  envPath?: string[];
  /** env 键：期望值映射；undefined 表示删除该键。 */
  envKeys?: Record<string, string | undefined>;
  conflictReason?: string;
}

export interface Plan {
  ops: PlanOp[];
  conflicts: PlanOp[];
  hasChanges: boolean;
  skipped: { id: string; label: string; reason: string }[];
}

export interface SyncOptions {
  agents?: string[];
  includeMcp?: boolean;
  includeProviders?: boolean;
  /** use 命令：写入默认模型（路由）。 */
  model?: string;
  /** claude 档位：true = 只写 ANTHROPIC_MODEL；false = 全部档位（官方习惯）。 */
  modelOnly?: boolean;
  /** Claude Code /model 候选项；未指定时不接管 modelPicker。 */
  pickerModels?: string[];
  effort?: string;
  /** pi 专用：把网关密钥明文写入 models.json（环境变量不可用时）。 */
  literalKey?: boolean;
  force?: boolean;
}

export interface PlanContextInput {
  env: NodeJS.ProcessEnv;
  config: MagpieCliConfig;
  settings: ResolvedSettings;
  /** 远程 /v1/models 的模型 id 列表（pi/dsh/opencode 的 provider 条目需要）。 */
  gatewayModels?: string[];
}

function pickKeys(obj: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (k in obj) out[k] = obj[k];
  return out;
}

interface OursVerdict {
  ours: boolean;
  note: string;
}

/** 判断既有条目是否可视为“我们的”（有 state 记录，或指向同一网关）。 */
function judgeOwnership(
  current: unknown,
  rec: EntryRecord | undefined,
  settings: ResolvedSettings,
  foreignKind: string,
): OursVerdict {
  const currentHash = canonicalHash(current);
  if (rec !== undefined && rec.hash === currentHash) {
    return { ours: true, note: '' };
  }
  const url = extractEntryUrl(current);
  if (!rec && isSameGatewayHubUrl(url, settings.server)) {
    return { ours: true, note: `既有条目指向同一网关但内容不同（可能由 magpie 官方应用写入），将覆盖` };
  }
  return {
    ours: false,
    note: url !== undefined
      ? `检测到指向其他地址的条目：${url}`
      : `检测到内容不明的既有${foreignKind}，且无 magpie-cli 写入记录`,
  };
}

/* ------------------------------------------------------------------ */
/* 表模式读写分发（format × mode）                                       */
/* ------------------------------------------------------------------ */

type EntryMode = 'value' | 'table';

export function readTable(text: string, format: FileFormat, path: string[]): Record<string, unknown> | undefined {
  switch (format) {
    case 'toml': return getTomlTable(text, path);
    case 'yaml': return getYamlTable(text, path);
    default: return getJsoncTable(text, path);
  }
}

export function writeTableEntries(text: string, format: FileFormat, path: string[], entries: Record<string, unknown>): string {
  switch (format) {
    case 'toml': return setTomlEntries(text, path, entries).text;
    case 'yaml': return setYamlEntries(text, path, entries).text;
    default: return setJsoncEntries(text, path, entries).text;
  }
}

export function removeTableEntries(text: string, format: FileFormat, path: string[], keys: string[]): string {
  switch (format) {
    case 'toml': return removeTomlEntries(text, path, keys).text;
    case 'yaml': return removeYamlEntries(text, path, keys).text;
    default: return removeJsoncEntries(text, path, keys).text;
  }
}

export function removeTableWhole(text: string, format: FileFormat, path: string[]): string {
  switch (format) {
    case 'toml': return removeTomlTable(text, path).text;
    case 'yaml': return removeYamlTable(text, path).text;
    default: return removeJsoncTable(text, path).text;
  }
}

/* ------------------------------------------------------------------ */
/* 通用文件条目规划（value / table × json|jsonc|toml|yaml）              */
/* ------------------------------------------------------------------ */

interface FileEntryInput {
  stateKey: string;
  kind: OpKind;
  agent: string;
  agentLabel: string;
  target: string;
  file: string;
  format: FileFormat;
  path: string[];
  mode: EntryMode;
  /** value：路径处的整个值；table：要合并进映射的键值对象。 */
  desired: unknown;
  force: boolean;
  /** 冲突提示里的中文称呼。 */
  noun: string;
}

async function planFileEntry(input: FileEntryInput, state: CliState, settings: ResolvedSettings, chainFrom?: string): Promise<PlanOp> {
  const { stateKey, kind, agent, agentLabel, target, file, format, path, mode, desired, force, noun } = input;
  if (mode === 'value' && (format === 'toml' || format === 'yaml')) {
    throw usageError(`value 模式不支持 ${format} 格式（${file}）`);
  }
  const rec = state.entries[stateKey];
  const found = await readFileIfExists(file);
  const existed = found !== undefined;
  const text = found?.content ?? '';
  // 同文件多个 op（provider + 模型键）时，后续 op 从前一个 op 的结果接着算，
  // 但备份/预检仍以磁盘真实内容为准。
  const effective = chainFrom ?? text;

  const base = {
    id: stateKey,
    kind,
    agent,
    agentLabel,
    target,
    file,
    format,
    mode,
    existed,
    prevContent: existed ? text : undefined,
    entryPath: path,
    entryValue: desired,
  };

  const location = path.length === 0 ? '(根)' : path.join('.');
  const conflictOp = (reason: string): PlanOp => ({
    ...base,
    action: 'conflict',
    summary: `${noun}冲突（${displayPath(file)}）`,
    changes: [reason, '确认影响范围后可加 --force 覆盖。'],
    conflictReason: reason,
  });

  // 候选列表不是网关条目，不能按 URL 推断归属；也要保护已被手动删除的列表。
  if (target === 'modelPicker' && !force) {
    const current = getJsoncValue(effective, path);
    const tracked = rec?.file === file && canonicalEqual(rec.path, path);
    if (current === undefined && tracked) return conflictOp('modelPicker 已被外部删除，继续将重新写入。');
    if (current !== undefined && !canonicalEqual(current, desired) && (!tracked || rec.hash !== canonicalHash(current)))
      return conflictOp('现有 modelPicker 非本工具写入或已被修改，继续将替换整个候选列表。');
  }
  if (!existed) {
    const next = mode === 'value'
      ? setJsoncValue(effective, path, desired).text
      : writeTableEntries(effective, format, path, desired as Record<string, unknown>);
    return {
      ...base,
      action: 'create-file',
      summary: `新建配置文件并写入${noun} ${displayPath(file)}`,
      changes: [describeEntry(mode, format, path, desired)],
      nextContent: next,
    };
  }

  if (mode === 'table') {
    const desiredEntries = desired as Record<string, unknown>;
    const table = readTable(effective, format, path);
    if (table === undefined) {
      const next = writeTableEntries(effective, format, path, desiredEntries);
      return {
        ...base,
        action: 'create-entry',
        summary: `写入 ${describeLocation(format, path)}（${displayPath(file)}）`,
        changes: Object.entries(desiredEntries).map(([k, v]) => `${k} = ${maskValueTree(v, k)}`),
        nextContent: next,
      };
    }
    const keys = Object.keys(desiredEntries);
    const oursView = pickKeys(table, keys);
    if (canonicalEqual(oursView, desiredEntries)) {
      return {
        ...base,
        action: 'keep',
        summary: `${describeLocation(format, path)} 已是目标状态（${displayPath(file)}）`,
        changes: [],
      };
    }
    // 目标键全部不存在 → 新建，不涉及所有权
    const missingAll = keys.every((k) => !(k in table));
    if (missingAll) {
      const next = writeTableEntries(effective, format, path, desiredEntries);
      return {
        ...base,
        action: 'create-entry',
        summary: `写入 ${describeLocation(format, path)}（${displayPath(file)}）`,
        changes: keys.map((k) => `${k} = ${maskValueTree(desiredEntries[k], k)}`),
        nextContent: next,
      };
    }
    const verdict = judgeOwnership(oursView, rec, settings, noun);
    if (!verdict.ours && !force) return conflictOp(verdict.note);
    const next = writeTableEntries(effective, format, path, desiredEntries);
    return {
      ...base,
      action: 'update-entry',
      summary: `更新 ${describeLocation(format, path)}（${displayPath(file)}）${verdict.note !== '' ? `（${verdict.note}）` : ''}`,
      changes: keys.map((k) => `${k}: ${maskValueTree(table[k], k)} → ${maskValueTree(desiredEntries[k], k)}`),
      nextContent: next,
    };
  }

  const current = getJsoncValue(effective, path);
  if (current === undefined) {
    const next = setJsoncValue(effective, path, desired).text;
    return {
      ...base,
      action: 'create-entry',
      summary: `写入 ${location}（${displayPath(file)}）`,
      changes: [`${location} = ${maskValueTree(desired, 'options')}`],
      nextContent: next,
    };
  }
  if (canonicalEqual(current, desired)) {
    return { ...base, action: 'keep', summary: `${location} 已是目标状态（${displayPath(file)}）`, changes: [] };
  }
  const verdict = judgeOwnership(current, rec, settings, noun);
  if (!verdict.ours && !force) return conflictOp(verdict.note);
  const next = setJsoncValue(effective, path, desired).text;
  return {
    ...base,
    action: 'update-entry',
    summary: `更新 ${location}（${displayPath(file)}）${verdict.note !== '' ? `（${verdict.note}）` : ''}`,
    changes: [`${location}: ${maskValueTree(current, 'options')} → ${maskValueTree(desired, 'options')}`],
    nextContent: next,
  };
}

function describeLocation(format: FileFormat, path: string[]): string {
  if (format === 'toml') return path.length === 0 ? '根表键' : `TOML 表 [${path.join('.')}]`;
  if (format === 'yaml') return path.length === 0 ? '根映射键' : `YAML ${path.join('.')}`;
  return path.length === 0 ? '根对象键' : path.join('.');
}

function describeEntry(mode: EntryMode, format: FileFormat, path: string[], desired: unknown): string {
  if (mode === 'table') {
    const entries = Object.entries(desired as Record<string, unknown>);
    const head = describeLocation(format, path);
    return `${head} ${entries.map(([k, v]) => `${k} = ${maskValueTree(v, k)}`).join(', ')}`;
  }
  return `${path.join('.')} = ${maskValueTree(desired, 'options')}`;
}

/* ------------------------------------------------------------------ */
/* provider / 路由形状规格（按 agent id）                                */
/* ------------------------------------------------------------------ */

interface ProviderSpec {
  /** provider 条目是否需要远程模型列表。 */
  needsModels: boolean;
  build: (settings: ResolvedSettings, models: string[]) => unknown;
  /** 默认模型键目标；undefined = 该 agent 不支持路由键。 */
  model?: {
    path: string[];
    mode: EntryMode;
    build: (model: string) => unknown;
  };
}

export function providerSpecFor(adapter: AgentAdapter, spec: { effort?: string; literalKey?: boolean } = {}): ProviderSpec | undefined {
  const t = adapter.provider;
  if (t === undefined) return undefined;
  switch (adapter.id) {
    case 'opencode':
      return {
        needsModels: true,
        build: (s, models) => buildOpencodeProvider(s.server, s.key, models),
        model: { path: ['model'], mode: 'value', build: (m) => buildOpencodeModelValue(m) },
      };
    case 'codex':
      return {
        needsModels: false,
        build: (s) => buildCodexProvider(s.server),
        model: { path: t.model?.path ?? [], mode: 'table', build: (m) => ({ ...buildCodexModelKeys(m), ...(spec.effort ? { model_reasoning_effort: spec.effort } : {}) }) },
      };
    case 'pi':
      return {
        needsModels: true,
        build: (s, models) => buildPiProvider(s.server, models, spec.literalKey ? s.key : undefined),
        model: { path: t.model?.path ?? [], mode: 'table', build: (m) => buildPiModelKeys(m) },
      };
    case 'dsh':
      return {
        needsModels: true,
        build: (s, models) => buildDshProvider(s.server, models),
        model: { path: t.model?.path ?? [], mode: 'table', build: (m) => buildDshModelKeys(m) },
      };
    case 'hermes':
      return {
        needsModels: false,
        build: (s) => buildHermesProvider(s.server),
        model: { path: t.model?.path ?? [], mode: 'table', build: (m) => buildHermesModelKeys(m) },
      };
    default: {
      // 自定义 agent：形状跟随格式（JSON(C) → OpenCode；TOML → Codex；YAML → Hermes）
      if (t.format === 'yaml') {
        return { needsModels: false, build: (s) => buildHermesProvider(s.server) };
      }
      if (t.format === 'toml') {
        return { needsModels: false, build: (s) => buildCodexProvider(s.server) };
      }
      return {
        needsModels: true,
        build: (s, models) => buildOpencodeProvider(s.server, s.key, models),
      };
    }
  }
}

async function planProvider(
  adapter: AgentAdapter,
  spec: ProviderSpec,
  settings: ResolvedSettings,
  state: CliState,
  models: string[] | undefined,
  force: boolean,
): Promise<PlanOp | undefined> {
  const t = adapter.provider;
  if (t === undefined) return undefined;
  const desired = spec.build(settings, models ?? []);
  return await planFileEntry(
    {
      stateKey: `${adapter.id}:provider`,
      kind: 'provider-entry',
      agent: adapter.id,
      agentLabel: adapter.label,
      target: 'provider',
      file: t.file,
      format: t.format,
      path: t.path,
      mode: t.mode,
      desired,
      force,
      noun: 'provider 条目',
    },
    state,
    settings,
  );
}

async function planModelKeys(
  adapter: AgentAdapter,
  spec: ProviderSpec,
  settings: ResolvedSettings,
  state: CliState,
  model: string,
  force: boolean,
  chainFrom?: string,
): Promise<PlanOp | undefined> {
  const t = adapter.provider;
  if (t === undefined || spec.model === undefined) return undefined;
  const desired = spec.model.build(model);
  return await planFileEntry(
    {
      stateKey: `${adapter.id}:model`,
      kind: 'model-keys',
      agent: adapter.id,
      agentLabel: adapter.label,
      target: 'model',
      file: t.model?.file ?? t.file,
      format: t.model?.format ?? t.format,
      path: spec.model.path,
      mode: spec.model.mode,
      desired,
      force,
      noun: '默认模型键',
    },
    state,
    settings,
    chainFrom,
  );
}

/* ------------------------------------------------------------------ */
/* env 键规划（claude：网关接入 + 模型档位）                             */
/* ------------------------------------------------------------------ */

async function planEnvKeys(
  adapter: AgentAdapter,
  target: NonNullable<AgentAdapter['env']>,
  settings: ResolvedSettings,
  state: CliState,
  opts: SyncOptions,
  force: boolean,
): Promise<PlanOp> {
  const desiredKeys: Record<string, string | undefined> = {};
  const includeProviders = opts.includeProviders ?? true;
  if (includeProviders) Object.assign(desiredKeys, buildClaudeEnvKeys(settings.server, settings.key));
  if (opts.model !== undefined) {
    Object.assign(desiredKeys, buildClaudeModelKeys(opts.model, { modelOnly: opts.modelOnly }));
  }
  const found = await readFileIfExists(target.file);
  const existed = found !== undefined;
  const text = found?.content ?? '';
  if (includeProviders && !opts.modelOnly) {
    // 第三方模型覆盖键在接入时顺带清空：无需写入记录（预览可见，「恢复接入前配置」会还原）。
    for (const key of foreignClaudeEnvKeys(getJsoncTable(text, target.envPath))) desiredKeys[key] = undefined;
  }
  const changes: string[] = [];
  let anyDiff = false;
  let anyConflict = false;
  const conflictNotes: string[] = [];

  for (const [key, desiredValue] of Object.entries(desiredKeys)) {
    const stateKey = `${adapter.id}:env:${key}`;
    const rec = state.entries[stateKey];
    const full = [...target.envPath, key];
    const current = existed ? getJsoncValue(text, full) : undefined;
    if (desiredValue === undefined && isForeignClaudeEnvKey(key)) {
      if (current !== undefined) {
        changes.push(`${key}: 清空外来模型覆盖（原 ${maskValueTree(current, key)}）`);
        anyDiff = true;
      }
      continue;
    }
    if (canonicalEqual(current, desiredValue)) {
      changes.push(`${key}: 已是目标值（${maskValueTree(current, key)}）`);
      continue;
    }
    anyDiff = true;
    if (desiredValue === undefined) {
      if (current === undefined) {
        changes.push(`${key}: 本就不存在`);
        continue;
      }
      const ours = rec !== undefined && rec.hash === canonicalHash(current);
      if (!ours && !force) {
        anyConflict = true;
        conflictNotes.push(`${key}: 当前值（${maskValueTree(current, key)}）无 magpie-cli 写入记录`);
        continue;
      }
      changes.push(`${key}: 删除（原 ${maskValueTree(current, key)}）`);
      continue;
    }
    if (current === undefined) {
      changes.push(`${key}: 新增（${maskValueTree(desiredValue, key)}）`);
      continue;
    }
    const ours = rec !== undefined && rec.hash === canonicalHash(current);
    if (!ours && !force) {
      anyConflict = true;
      conflictNotes.push(`${key}: 现有值（${maskValueTree(current, key)}）非 magpie-cli 写入`);
      continue;
    }
    changes.push(`${key}: ${maskValueTree(current, key)} → ${maskValueTree(desiredValue, key)}`);
  }

  const stateKey = `${adapter.id}:env`;
  const base = {
    id: stateKey,
    kind: 'env-keys' as const,
    agent: adapter.id,
    agentLabel: adapter.label,
    target: 'env',
    file: target.file,
    format: 'json' as FileFormat,
    existed,
    prevContent: existed ? text : undefined,
    envPath: target.envPath,
    envKeys: desiredKeys,
  };

  if (anyConflict) {
    return {
      ...base,
      action: 'conflict',
      summary: `env 键冲突（${displayPath(target.file)}）`,
      changes: [...conflictNotes, '可加 --force 覆盖。'],
      conflictReason: conflictNotes.join('；'),
    };
  }
  if (!anyDiff) {
    return { ...base, action: 'keep', summary: `env 键已是目标状态（${displayPath(target.file)}）`, changes };
  }
  if (!existed) {
    const next = setJsoncValue('', target.envPath, Object.fromEntries(Object.entries(desiredKeys).filter(([, v]) => v !== undefined))).text;
    return {
      ...base,
      action: 'create-file',
      summary: `新建配置并写入 env 键（${displayPath(target.file)}）`,
      changes,
      nextContent: next,
      envKeys: desiredKeys,
    };
  }
  let next = text;
  for (const [key, value] of Object.entries(desiredKeys)) {
    const full = [...target.envPath, key];
    next = value === undefined ? removeJsoncValue(next, full).text : setJsoncValue(next, full, value).text;
  }
  return {
    ...base,
    action: 'update-entry',
    summary: `更新 env 键（${displayPath(target.file)}）`,
    changes,
    nextContent: next,
    envKeys: desiredKeys,
  };
}

/* ------------------------------------------------------------------ */
/* 主入口                                                              */
/* ------------------------------------------------------------------ */

/** 生成同步计划（sync 与 use 共用）。 */
export async function planSync(input: PlanContextInput, opts: SyncOptions): Promise<Plan> {
  const { env, config, settings } = input;
  const wrappedState = await readState(env);
  const state = wrappedState.state;
  const all = collectAdapters(env, config.agents);
  const knownIds = all.map((a) => a.id);
  if (opts.agents !== undefined) {
    for (const id of opts.agents) {
      if (!knownIds.includes(id)) {
        throw usageError(`未知的 agent：${id}（可用：${knownIds.join(', ')}）`);
      }
    }
  }
  const includeProviders = opts.includeProviders ?? (config.sync?.providers ?? true);
  const includeMcp = opts.includeMcp ?? (config.sync?.mcp ?? false);

  const ops: PlanOp[] = [];
  const conflicts: PlanOp[] = [];
  const skipped: Plan['skipped'] = [];

  for (const adapter of all) {
    if (opts.agents !== undefined && !opts.agents.includes(adapter.id)) continue;
    if (!adapterEnabled(adapter)) {
      skipped.push({ id: adapter.id, label: adapter.label, reason: '已在配置中禁用' });
      continue;
    }
    const explicit = opts.agents !== undefined && opts.agents.includes(adapter.id);
    if (!adapter.detected && !explicit) {
      skipped.push({ id: adapter.id, label: adapter.label, reason: '未检测到安装（目录/配置不存在）' });
      continue;
    }

    // provider / 路由（claude 走 env，不含在此）
    const spec = providerSpecFor(adapter, { effort: opts.effort, literalKey: opts.literalKey });
    const providerTarget = adapter.provider;
    if (spec !== undefined && providerTarget !== undefined) {
      const missingModels = spec.needsModels && (input.gatewayModels === undefined || input.gatewayModels.length === 0);
      if (includeProviders && missingModels) {
        // provider 条目与路由键都依赖它，一起跳过
        skipped.push({ id: adapter.id, label: adapter.label, reason: '无法获取远程模型列表（/v1/models）' });
      } else {
        let providerOp: PlanOp | undefined;
        if (includeProviders) {
          providerOp = await planProvider(adapter, spec, settings, state, input.gatewayModels, opts.force === true);
          if (providerOp !== undefined) {
            if (providerOp.action === 'conflict') conflicts.push(providerOp);
            else ops.push(providerOp);
          }
        }
        if (opts.model !== undefined && spec.model !== undefined) {
          const modelFile = providerTarget.model?.file ?? providerTarget.file;
          // 同文件且 provider op 本次有写入时，模型键从其结果接着规划
          const chain =
            providerOp !== undefined &&
            providerOp.action !== 'conflict' &&
            providerOp.action !== 'keep' &&
            providerOp.nextContent !== undefined &&
            providerOp.file === modelFile
              ? providerOp.nextContent
              : undefined;
          const op2 = await planModelKeys(adapter, spec, settings, state, opts.model, opts.force === true, chain);
          if (op2 !== undefined) {
            if (op2.action === 'conflict') conflicts.push(op2);
            else ops.push(op2);
          }
        }
      }
    } else if (includeProviders && adapter.mcp !== undefined && adapter.id !== 'claude-code') {
      skipped.push({ id: adapter.id, label: adapter.label, reason: '暂不支持 provider 接入（后续版本考虑）' });
    }
    // claude 的网关 env 键（provider 部分）+ 档位（model 部分）
    if (adapter.env !== undefined && adapter.id === 'claude-code' && (includeProviders || opts.model !== undefined)) {
      const op = await planEnvKeys(adapter, adapter.env, settings, state, { ...opts, includeProviders }, opts.force === true);
      if (op.action === 'conflict') conflicts.push(op);
      else ops.push(op);
      if (includeProviders && !opts.modelOnly && opts.pickerModels !== undefined) {
        if (!opts.pickerModels.length) throw usageError('至少选择一个候选模型。');
        const picker = await planFileEntry({
          stateKey: `${adapter.id}:modelPicker`, kind: 'model-keys', target: 'modelPicker',
          agent: adapter.id, agentLabel: adapter.label, file: adapter.env.file, format: 'json',
          path: ['modelPicker'], mode: 'value', force: opts.force === true, noun: '候选模型 modelPicker',
          desired: {
            replaceBuiltInOptions: true,
            options: opts.pickerModels.map((model) => ({ model, label: model })),
          },
        }, state, settings, op.nextContent);
        if (picker.action === 'conflict') conflicts.push(picker);
        else ops.push(picker);
      }
    }

    // MCP hub（可选项）
    if (includeMcp && adapter.mcp !== undefined) {
      const prior = [...ops].reverse().find(o => o.file === adapter.mcp?.file && o.nextContent !== undefined);
      const op = await planMcp(adapter, adapter.mcp, settings, state, opts.force === true, prior?.nextContent);
      if (op.action === 'conflict') conflicts.push(op);
      else ops.push(op);
    }
  }

  return { ops, conflicts, hasChanges: ops.some((op) => op.action !== 'keep'), skipped };
}

async function planMcp(
  adapter: AgentAdapter,
  target: NonNullable<AgentAdapter['mcp']>,
  settings: ResolvedSettings,
  state: CliState,
  force: boolean,
  chainFrom?: string,
): Promise<PlanOp> {
  const isTable = target.format === 'toml' || target.format === 'yaml';
  const desired = target.format === 'toml'
    ? buildCodexTableEntries(settings.server, settings.key)
    : buildMcpEntry(target.shape ?? 'claude', { serverUrl: settings.server, key: settings.key, agentId: adapter.id });
  return await planFileEntry(
    {
      stateKey: `${adapter.id}:mcp`,
      kind: 'mcp-entry',
      agent: adapter.id,
      agentLabel: adapter.label,
      target: 'mcp',
      file: target.file,
      format: target.format,
      path: target.path,
      mode: isTable ? 'table' : 'value',
      desired,
      force,
      noun: 'mcp 条目',
    },
    state,
    settings,
    chainFrom,
  );
}

/* ------------------------------------------------------------------ */
/* unlink 规划                                                          */
/* ------------------------------------------------------------------ */

export interface UnlinkOptions {
  modelsOnly?: boolean;
  agents?: string[];
  force?: boolean;
}

interface RemoveTarget extends FileRef {
  mode: EntryMode;
}

/** 生成解除托管（unlink）计划：只删除 magpie-cli 托管的条目。 */
export async function planUnlink(input: PlanContextInput, opts: UnlinkOptions): Promise<Plan> {
  const { env, config, settings } = input;
  const wrapped = await readState(env);
  const state = wrapped.state;
  const all = collectAdapters(env, config.agents);
  const knownIds = all.map((a) => a.id);
  if (opts.agents !== undefined) {
    for (const id of opts.agents) {
      if (!knownIds.includes(id)) throw usageError(`未知的 agent：${id}（可用：${knownIds.join(', ')}）`);
    }
  }
  const ops: PlanOp[] = [];
  const conflicts: PlanOp[] = [];
  const skipped: Plan['skipped'] = [];
  const force = opts.force === true;
  const fileChain = new Map<string, string>();

  for (const adapter of all) {
    if (opts.agents !== undefined && !opts.agents.includes(adapter.id)) continue;
    const explicit = opts.agents !== undefined && opts.agents.includes(adapter.id);
    if (!adapter.detected && !explicit) {
      skipped.push({ id: adapter.id, label: adapter.label, reason: '未检测到安装' });
      continue;
    }
    if (!opts.modelsOnly && adapter.mcp !== undefined) {
      // 同文件可能有多个删除 op（mcp/provider/model），按文件链式衔接
      const chainFor = (file: string): string | undefined => fileChain.get(file);
      const mcpMode: EntryMode = adapter.mcp.format === 'toml' || adapter.mcp.format === 'yaml' ? 'table' : 'value';
      // mcp 条目（如有记录）
      const mcpOp = await planEntryRemove(
        adapter,
        { file: adapter.mcp.file, format: adapter.mcp.format, path: adapter.mcp.path, mode: mcpMode },
        settings, state, `${adapter.id}:mcp`, 'mcp 条目', force, chainFor(adapter.mcp.file),
      );
      if (mcpOp === 'absent') skipped.push({ id: adapter.id, label: adapter.label, reason: '无 mcp 条目可移除' });
      else if (mcpOp !== undefined) {
        if (mcpOp.action === 'conflict') conflicts.push(mcpOp);
        else { ops.push(mcpOp); if (mcpOp.nextContent !== undefined) fileChain.set(mcpOp.file, mcpOp.nextContent); }
      }
    }
    if (adapter.provider !== undefined) {
      const t = adapter.provider;
      const chainFor = (file: string): string | undefined => fileChain.get(file);
      // provider 条目（整条移除）
      const provOp = await planEntryRemove(
        adapter,
        { file: t.file, format: t.format, path: t.path, mode: t.mode },
        settings, state, `${adapter.id}:provider`, 'provider 条目', force, chainFor(t.file),
      );
      if (provOp === 'absent') skipped.push({ id: adapter.id, label: adapter.label, reason: '无 provider 条目可移除' });
      else if (provOp !== undefined) {
        if (provOp.action === 'conflict') conflicts.push(provOp);
        else { ops.push(provOp); if (provOp.nextContent !== undefined) fileChain.set(provOp.file, provOp.nextContent); }
      }

      // 默认模型键（逐键移除）
      const spec = providerSpecFor(adapter);
      if (spec?.model !== undefined) {
        const modelOp = await planModelKeysRemove(
          adapter, t, spec, settings, state, force, chainFor(t.model?.file ?? t.file),
        );
        if (modelOp !== undefined) {
          if (modelOp.action === 'conflict') conflicts.push(modelOp);
          else { ops.push(modelOp); if (modelOp.nextContent !== undefined) fileChain.set(modelOp.file, modelOp.nextContent); }
        }
      }
    }
    // claude env 键
    if (adapter.env !== undefined) {
      if (adapter.id === 'claude-code') {
        const file = adapter.env.file;
        const picker = await planEntryRemove(
          adapter, { file, format: 'json', path: ['modelPicker'], mode: 'value' },
          settings, state, `${adapter.id}:modelPicker`, '候选模型 modelPicker', force, fileChain.get(file),
        );
        if (picker && picker !== 'absent') {
          if (picker.action === 'conflict') conflicts.push(picker);
          else {
            ops.push(picker);
            if (picker.nextContent !== undefined) fileChain.set(file, picker.nextContent);
          }
        }
      }
      const op = await planEnvRemove(adapter, adapter.env, state, force, chainForFile(adapter.env.file, fileChain));
      if (op === undefined) skipped.push({ id: adapter.id, label: adapter.label, reason: '没有记录在案的 env 键' });
      else if (op.action === 'conflict') conflicts.push(op);
      else { ops.push(op); if (op.nextContent !== undefined) fileChain.set(op.file, op.nextContent); }
    }
  }
  return { ops, conflicts, hasChanges: ops.length > 0, skipped };
}

function chainForFile(file: string, chain: Map<string, string>): string | undefined {
  return chain.get(file);
}

/** 按 stateKey 找 desired 形状：unlink 时我们不知道 desired，只凭记录判断所有权后删除。 */
async function planEntryRemove(
  adapter: AgentAdapter,
  target: RemoveTarget,
  _settings: ResolvedSettings,
  state: CliState,
  stateKey: string,
  noun: string,
  force: boolean,
  chainFrom?: string,
): Promise<PlanOp | undefined | 'absent'> {
  const rec = state.entries[stateKey];
  if (!rec || rec.file !== target.file || !canonicalEqual(rec.path, target.path)) return undefined;
  const found = await readFileIfExists(target.file);
  if (found === undefined) return rec !== undefined ? 'absent' : undefined;
  const text = found.content;
  const effective = chainFrom ?? text;
  const targetLabel = stateKey.endsWith(':modelPicker') ? 'modelPicker' : stateKey.endsWith(':provider') ? 'provider' : 'mcp';
  const kind: OpKind = targetLabel === 'modelPicker' ? 'model-keys' : targetLabel === 'provider' ? 'provider-entry' : 'mcp-entry';
  const path = target.path;

  let current: unknown;
  if (target.mode === 'table') {
    current = readTable(effective, target.format, path);
    if (current === undefined) return rec !== undefined ? 'absent' : undefined;
  } else {
    current = getJsoncValue(effective, path);
    if (current === undefined) return rec !== undefined ? 'absent' : undefined;
  }

  const ours = canonicalHash(current) === rec.hash;
  const verdict = { ours, note: ours ? '' : `${noun} 已被修改，不能安全删除` };
  if (!verdict.ours && !force) {
    return {
      id: stateKey,
      kind,
      agent: adapter.id,
      agentLabel: adapter.label,
      target: targetLabel,
      file: target.file,
      format: target.format,
      mode: target.mode,
      existed: true,
      prevContent: text,
      entryPath: path,
      action: 'conflict',
      summary: `${noun}冲突（${displayPath(target.file)}）`,
      changes: [verdict.note, 'unlink 默认只删除 magpie-cli 自己写入的条目；如需强行删除请加 --force。'],
      conflictReason: verdict.note,
    };
  }

  const next = target.mode === 'table'
    ? removeTableWhole(effective, target.format, path)
    : removeJsoncValue(effective, path).text;
  return {
    id: stateKey,
    kind,
    agent: adapter.id,
    agentLabel: adapter.label,
    target: targetLabel,
    file: target.file,
    format: target.format,
    mode: target.mode,
    existed: true,
    prevContent: text,
    entryPath: path,
    action: 'remove-entry',
    summary: `移除${noun}（${displayPath(target.file)}）`,
    changes: [verdict.note !== '' ? verdict.note : '该条目由 magpie-cli 写入，可安全移除。'],
    nextContent: next,
  };
}

async function planModelKeysRemove(
  adapter: AgentAdapter,
  t: NonNullable<AgentAdapter['provider']>,
  spec: ProviderSpec,
  settings: ResolvedSettings,
  state: CliState,
  force: boolean,
  chainFrom?: string,
): Promise<PlanOp | undefined> {
  if (spec.model === undefined) return undefined;
  const stateKey = `${adapter.id}:model`;
  const rec = state.entries[stateKey];
  if (rec === undefined) return undefined;
  const file = t.model?.file ?? t.file;
  const format = t.model?.format ?? t.format;
  const path = spec.model.path;
  if (rec.file !== file || !canonicalEqual(rec.path, path)) return undefined;
  const mode = spec.model.mode;
  const keys = mode === 'table' ? Object.keys(spec.model.build('') as Record<string, unknown>) : [];

  const found = await readFileIfExists(file);
  if (found === undefined) return undefined;
  const text = found.content;
  const effective = chainFrom ?? text;

  let current: unknown;
  if (mode === 'table') {
    const table = readTable(effective, format, path);
    if (table === undefined) return undefined;
    current = pickKeys(table, keys);
  } else {
    current = getJsoncValue(effective, path);
    if (current === undefined) return undefined;
  }

  const verdict = judgeOwnership(current, rec, settings, '默认模型键');
  if (!verdict.ours && !force) {
    return {
      id: stateKey,
      kind: 'model-keys',
      agent: adapter.id,
      agentLabel: adapter.label,
      target: 'model',
      file,
      format,
      mode,
      existed: true,
      prevContent: text,
      entryPath: path,
      tableKeys: mode === 'table' ? keys : undefined,
      action: 'conflict',
      summary: `默认模型键冲突（${displayPath(file)}）`,
      changes: [verdict.note, '确认后加 --force 一并删除。'],
      conflictReason: verdict.note,
    };
  }

  const next = mode === 'table'
    ? removeTableEntries(effective, format, path, keys)
    : removeJsoncValue(effective, path).text;
  return {
    id: stateKey,
    kind: 'model-keys',
    agent: adapter.id,
    agentLabel: adapter.label,
    target: 'model',
    file,
    format,
    mode,
    existed: true,
    prevContent: text,
    entryPath: path,
    tableKeys: mode === 'table' ? keys : undefined,
    action: 'remove-entry',
    summary: `移除默认模型键（${displayPath(file)}）`,
    changes: [verdict.note !== '' ? verdict.note : '恢复 agent 自行选择模型。'],
    nextContent: next,
  };
}

async function planEnvRemove(
  adapter: AgentAdapter,
  target: NonNullable<AgentAdapter['env']>,
  state: CliState,
  force: boolean,
  chainFrom?: string,
): Promise<PlanOp | undefined> {
  const prefix = `${adapter.id}:env:`;
  const recordedKeys = Object.keys(state.entries)
    .filter((k) => k.startsWith(prefix))
    .map((k) => k.slice(prefix.length));
  if (recordedKeys.length === 0) return undefined;

  const found = await readFileIfExists(target.file);
  if (found === undefined) return undefined;
  const text = found.content;

  const base = {
    id: `${adapter.id}:env`,
    kind: 'env-keys' as const,
    agent: adapter.id,
    agentLabel: adapter.label,
    target: 'env',
    file: target.file,
    format: 'json' as FileFormat,
    existed: true,
    prevContent: text,
    envPath: target.envPath,
  };

  const removeList: string[] = [];
  const changes: string[] = [];
  const conflictNotes: string[] = [];
  let anyConflict = false;
  for (const key of recordedKeys) {
    const rec = state.entries[`${adapter.id}:env:${key}`];
    if (rec.file !== target.file || !canonicalEqual(rec.path, [...target.envPath, key])) continue;
    const current = getJsoncValue(text, [...target.envPath, key]);
    if (current === undefined) {
      changes.push(`${key}: 本就不存在（将清除记录）`);
      removeList.push(key);
      continue;
    }
    const ours = rec !== undefined && rec.hash === canonicalHash(current);
    if (!ours && !force) {
      anyConflict = true;
      conflictNotes.push(`${key}: 当前值（${maskValueTree(current, key)}）与写入记录不符，保留`);
      continue;
    }
    removeList.push(key);
    changes.push(`${key}: 删除（原 ${maskValueTree(current, key)}）`);
  }
  if (removeList.length === 0 && !anyConflict) return undefined;

  if (anyConflict) {
    return {
      ...base,
      action: 'conflict',
      summary: `env 键冲突（${displayPath(target.file)}）`,
      changes: [...conflictNotes, '确认后加 --force 一并删除。'],
      conflictReason: conflictNotes.join('；'),
    };
  }

  let next = chainFrom ?? text;
  for (const key of removeList) {
    next = removeJsoncValue(next, [...target.envPath, key]).text;
  }
  return {
    ...base,
    action: 'remove-entry',
    summary: `移除托管的 env 键（${displayPath(target.file)}）`,
    changes,
    nextContent: next,
    envPath: target.envPath,
    envKeys: Object.fromEntries(removeList.map((k) => [k, undefined])),
  };
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                 */
/* ------------------------------------------------------------------ */

function actionGlyph(action: PlanAction): string {
  switch (action) {
    case 'create-file':
    case 'create-entry':
      return '+';
    case 'update-entry':
      return '~';
    case 'remove-entry':
      return '-';
    case 'keep':
      return '=';
    case 'conflict':
      return '×';
  }
}

/** 渲染计划为中文预览文本（敏感值已掩码）。 */
export function formatPlan(plan: Plan): string {
  const lines: string[] = [];
  const all = [...plan.ops, ...plan.conflicts];
  if (all.length === 0 && plan.skipped.length === 0) {
    lines.push('没有可管理的 agent 目标（都没有检测到或被禁用）。');
    return lines.join('\n');
  }
  let currentAgent = '';
  for (const op of all) {
    if (op.agent !== currentAgent) {
      currentAgent = op.agent;
      lines.push(`[${op.agentLabel}] (${op.agent})`);
    }
    lines.push(`  ${actionGlyph(op.action)} ${op.summary}`);
    for (const c of op.changes) lines.push(`      ${c}`);
    if (op.conflictReason !== undefined) lines.push('      ↑ 处理：确认后用 --force 覆盖。');
  }
  for (const s of plan.skipped) {
    lines.push(`[${s.label}] (${s.id}) — 跳过：${s.reason}`);
  }
  return lines.join('\n');
}

/** 供 status 命令复用：只读当前状态摘要。 */
export function summarizeOp(op: PlanOp): string {
  return `${actionGlyph(op.action)} ${op.summary}`;
}
