import * as path from 'node:path';
import { adapterEnabled, collectAdapters, type AgentAdapter, type FileRef } from './agents/adapters.js';
import { extractEntryUrl } from './agents/shapes.js';
import { applyPlan } from './apply.js';
import { pruneBackups } from './backup.js';
import { canonicalEqual, canonicalHash } from './canon.js';
import { cliHome, type MagpieCliConfig, type ResolvedSettings } from './config.js';
import { displayPath, readFileIfExists, withLock } from './fsx.js';
import { getJsoncValue, removeJsoncValue, setJsoncValue } from './jsonc.js';
import {
  planSync,
  planUnlink,
  providerSpecFor,
  readTable,
  removeTableEntries,
  removeTableWhole,
  writeTableEntries,
  type Plan,
  type PlanOp,
  type SyncOptions,
} from './plan.js';
import { listGatewayModels } from './server.js';
import { readState } from './state.js';
import { CliError, usageError } from './ui.js';

export interface Preferences {
  model?: string;
  models?: string[];
  /** 独立于默认模型和档位：未指定不托管，all 跟随网关，否则仅显示勾选的 ID。 */
  pickerModels?: 'all' | string[];
  effort?: string;
  modelOnly?: boolean;
  /** pi 专用：密钥明文写入配置（默认走环境变量引用）。 */
  literalKey?: boolean;
}

// An omitted before value denotes an originally absent field. Never copy the rest of the user's file.
interface Field extends FileRef {
  key?: string;
  before?: unknown;
  hash: string;
}
export interface Profile {
  agent: string;
  server: string;
  preferences: Preferences;
  fields: Field[];
}

export function selectAgent(
  env: NodeJS.ProcessEnv,
  config: MagpieCliConfig,
  ids?: string[],
  mcpOnly = false,
): AgentAdapter {
  const all = collectAdapters(env, config.agents);
  if (ids && ids.length !== 1) throw usageError('一次只配置一个 Agent。请指定 --agent <id>。');
  const candidates = ids
    ? all.filter((a) => a.id === ids[0])
    : all.filter((a) => a.detected && adapterEnabled(a) && (mcpOnly ? a.mcp : a.env || a.provider));
  if (candidates.length !== 1)
    throw usageError(
      `请用 --agent 指定一个 Agent，或直接运行 magpie-cli 进入菜单。可选：${all.map((a) => a.id).join(', ')}`,
    );
  const a = candidates[0];
  if (!adapterEnabled(a)) throw usageError(`${a.label} 已禁用`);
  if (!/^[\w.-]+$/.test(a.id)) throw usageError('Agent ID 不合法');
  return a;
}

export async function loadProfile(env: NodeJS.ProcessEnv, agent: string) {
  if (!/^[\w.-]+$/.test(agent)) throw usageError('Agent ID 不合法');
  const file = path.join(cliHome(env), 'baselines', agent + '.json');
  const raw = (await readFileIfExists(file))?.content;
  try {
    const profile: Profile | null = raw === undefined ? null : JSON.parse(raw);
    if (
      profile !== null &&
      (profile.agent !== agent || !Array.isArray(profile.fields) || !profile.fields.length || !profile.preferences)
    )
      throw new Error();
    return { file, raw, profile };
  } catch {
    throw new CliError(`${agent} 的原始快照损坏，拒绝覆盖。`);
  }
}

type Snapshot = Awaited<ReturnType<typeof loadProfile>>;
function attachProfile(plan: Plan, a: AgentAdapter, snapshot: Snapshot, profile: Profile | null): void {
  const next = JSON.stringify(profile, null, 2) + '\n';
  if (snapshot.raw === next) return;
  plan.ops.push({
    id: `${a.id}:profile`,
    agent: a.id,
    agentLabel: a.label,
    file: snapshot.file,
    format: 'json',
    target: 'profile',
    kind: 'profile',
    existed: snapshot.raw !== undefined,
    action: 'update-entry',
    prevContent: snapshot.raw,
    nextContent: next,
    changes: [],
    summary: profile ? '保存独立偏好和接入前快照（仅限当前用户）' : '解除该 Agent 的模型托管',
  });
  plan.hasChanges = true;
}

function valueAt(text: string, field: FileRef & { key?: string }): unknown {
  return field.key === undefined
    ? getJsoncValue(text, field.path)
    : readTable(text, field.format, field.path)?.[field.key];
}
function hash(value: unknown) {
  return canonicalHash([value !== undefined, value]);
}
function assertTarget(a: AgentAdapter, f: Field): void {
  const targets = [a.provider, a.provider?.model];
  const expected =
    targets.some((t) => t && t.file === f.file && t.format === f.format && canonicalEqual(t.path, f.path)) ||
    (a.env && a.env.file === f.file && f.format === 'json' && canonicalEqual(a.env.envPath, f.path)) ||
    (a.id === 'claude-code' && a.env?.file === f.file && f.format === 'json' && f.key === undefined &&
      canonicalEqual(f.path, ['modelPicker'])) ||
    (a.id === 'opencode' && a.provider?.file === f.file && canonicalEqual(f.path, ['model']));
  if (!expected) throw new CliError(`${a.label} 配置路径已变更，请先切回原路径再还原。`);
}
// Capture originals only once, including before any destructive provider takeover.
function snapshotFields(a: AgentAdapter, plan: Plan, profile: Profile | null): Field[] {
  const fields = profile?.fields.map((f) => ({ ...f })) ?? [];
  for (const f of fields) assertTarget(a, f);
  for (const op of plan.ops) {
    if (op.target === 'mcp') continue;
    const p = op.envPath ?? op.entryPath!;
    const values = op.envKeys ?? op.entryValue;
    if (values === undefined) continue;
    const keys = op.mode === 'value' ? [undefined] : Object.keys(values as object);
    for (const key of keys) {
      const ref = { file: op.file, format: op.format, path: p, key };
      const before = valueAt(op.prevContent ?? '', ref);
      const desired = key === undefined ? values : (values as Record<string, unknown>)[key];
      const existing = fields.find((f) => f.file === op.file && canonicalEqual(f.path, p) && f.key === key);
      if (existing) existing.hash = hash(desired);
      else fields.push({ ...ref, before, hash: hash(desired) });
    }
  }
  return fields;
}

export async function gatewayModels(settings: ResolvedSettings): Promise<string[]> {
  const list = await listGatewayModels(settings.server, settings.key);
  if (!list.models.length) throw new CliError(list.detail ?? '网关未返回可用模型，未写入任何配置。');
  return list.models;
}

// undefined 表示尚未托管；空数组表示已选的模型全部下架。
export function selectedModels(selection: Preferences['pickerModels'], models: string[]): string[] | undefined {
  if (selection === undefined) return undefined;
  return selection === 'all' ? models : models.filter((id) => selection.includes(id));
}

// CLI 保存的凭据不会自动传给 Agent 进程。同步和诊断必须按同一种凭据方式判断。
export function needsLaunchEnv(a: AgentAdapter, prefs?: Preferences): boolean {
  return a.provider?.mode === 'table' && a.id !== 'opencode' && !(a.id === 'pi' && prefs?.literalKey === true);
}

export async function prepareSync(
  env: NodeJS.ProcessEnv,
  config: MagpieCliConfig,
  settings: ResolvedSettings,
  a: AgentAdapter,
  snapshot: Snapshot,
  preferences: Preferences,
  opts: SyncOptions = {},
): Promise<Plan> {
  const providers = opts.includeProviders ?? true;
  const mcp = opts.includeMcp ?? false;
  if (!a.provider && !a.env && (providers || preferences.model)) throw usageError(`${a.label} 不支持模型接入。`);
  if (mcp && !a.mcp) throw usageError(`${a.label} 不支持 MCP。`);
  const literal = a.id === 'pi' && preferences.literalKey === true;
  if (providers && needsLaunchEnv(a, preferences) && env.MAGPIE_GATEWAY_KEY?.trim() !== settings.key) {
    throw new CliError(
      a.id === 'pi'
        ? 'pi 缺少匹配的 MAGPIE_GATEWAY_KEY。请在启动 CLI 和 pi 的环境中设置该变量，或通过「模型配置 → 凭据方式」或 --literal-key 明文写入 models.json。'
        : `${a.label} 在运行时读取启动环境的 MAGPIE_GATEWAY_KEY（配置里只保存引用）。当前环境未设置或与网关密钥不一致：请先 export MAGPIE_GATEWAY_KEY（与网关密钥一致），再重启 magpie-cli 与该 Agent。`,
    );
  }
  const models = await gatewayModels(settings);
  const visible = selectedModels(preferences.models, models) ?? models;
  const picker = providers && !preferences.modelOnly ? selectedModels(preferences.pickerModels, models) : undefined;
  if (picker?.length === 0) throw new CliError('候选模型均已不可用，请用「同步模型」重新选择。');
  if (picker && Array.isArray(preferences.pickerModels) &&
      !canonicalEqual(preferences.pickerModels, snapshot.profile?.preferences.pickerModels)) {
    const missing = preferences.pickerModels.filter((id) => !models.includes(id));
    if (missing.length) throw new CliError(`候选模型不在网关列表：${missing.join(', ')}`);
  }
  if (!visible.length) throw new CliError('选中的模型均已不可用，请用「同步模型」重新选择。');
  if (preferences.model && !visible.includes(preferences.model))
    throw new CliError(`模型 ${preferences.model} 不在可用列表，请重新选择。`);
  if (preferences.model && a.provider && !providerSpecFor(a)?.model)
    throw usageError(`${a.label} 不支持设置默认模型。`);
  const plan = await planSync(
    { env, config, settings, gatewayModels: visible },
    {
      ...opts,
      agents: [a.id],
      includeProviders: providers,
      includeMcp: mcp,
      modelOnly: preferences.modelOnly,
      literalKey: literal,
      model: preferences.model,
      pickerModels: picker,
      effort: preferences.effort,
    },
  );
  if (plan.conflicts.length) return plan;
  if (!plan.ops.length) throw new CliError(plan.skipped[0]?.reason ?? '没有可写目标。');
  if (providers || preferences.model) {
    if (!providers && snapshot.profile?.server && snapshot.profile.server !== settings.server) {
      throw new CliError('网关发生变化，请先更新该 Agent 的网关配置。');
    }
    const fields = snapshotFields(a, plan, snapshot.profile);
    if (fields.length) {
      // modelOnly 是单次调用的模式；保存它会让后续普通 sync 一直降级为主档位写入。
      const { modelOnly: _mode, ...stored } = preferences;
      attachProfile(plan, a, snapshot, { agent: a.id, preferences: stored, server: settings.server, fields });
    }
  }
  return plan;
}

export async function commit(env: NodeJS.ProcessEnv, config: MagpieCliConfig, plan: Plan, reason: string) {
  if (new Set(plan.ops.map((op) => op.agent)).size !== 1) throw usageError('一次只能修改一个 Agent。');
  return withLock(path.join(cliHome(env), 'locks', 'apply'), 60_000, async () => {
    const result = await applyPlan(env, plan, reason, true);
    await pruneBackups(env, config.backup?.keep && config.backup.keep > 0 ? config.backup.keep : 30);
    return result;
  });
}

export type ResetMode = 'original' | 'default';
export async function prepareReset(
  env: NodeJS.ProcessEnv,
  config: MagpieCliConfig,
  a: AgentAdapter,
  mode: ResetMode,
  force = false,
): Promise<Plan> {
  const snapshot = await loadProfile(env, a.id);
  const profile = snapshot.profile;
  if (!profile) {
    if (mode === 'original') throw new CliError('没有接入前快照；旧版本用户请查看历史备份。');
    // v0.4：只清理有写入记录且当前值一致的模型字段；绝不按 URL 猜测所有权。
    const settings: ResolvedSettings = { server: '', key: '', serverSource: 'config', keySource: 'config' };
    const legacy = await planUnlink({ env, config, settings }, { agents: [a.id], modelsOnly: true });
    if (!legacy.ops.length && !legacy.conflicts.length)
      throw new CliError('没有该 Agent 的模型托管记录，未做修改。');
    return legacy;
  }
  const plan: Plan = { ops: [], conflicts: [], skipped: [], hasChanges: false };
  for (const file of new Set(profile.fields.map((f) => f.file))) {
    const fields = profile.fields.filter((f) => f.file === file);
    const found = await readFileIfExists(file);
    let text = found?.content ?? '';
    const changes: string[] = [];
    const drift: string[] = [];
    for (const f of fields) {
      assertTarget(a, f);
      const current = valueAt(text, f);
      const name = [...f.path, ...(f.key === undefined ? [] : [f.key])].join('.');
      const value = mode === 'original' ? f.before : undefined;
      if (hash(current) === hash(value)) continue;
      if (hash(current) !== f.hash) drift.push(name);
      changes.push(`${name}：${value === undefined ? '移除覆盖' : '恢复原值'}`);
      if (f.key === undefined) {
        text = value === undefined ? removeJsoncValue(text, f.path).text : setJsoncValue(text, f.path, value).text;
      } else if (value !== undefined) {
        text = writeTableEntries(text, f.format, f.path, { [f.key]: value });
      } else {
        const table = readTable(text, f.format, f.path);
        text =
          f.path.length && table && Object.keys(table).length === 1 && canonicalEqual(f.path, a.provider?.path)
            ? removeTableWhole(text, f.format, f.path)
            : removeTableEntries(text, f.format, f.path, [f.key]);
      }
    }
    for (const f of fields) {
      if (hash(valueAt(text, f)) !== hash(mode === 'original' ? f.before : undefined))
        throw new CliError('无法安全还原，请检查配置文件。');
    }
    const op: PlanOp = {
      id: `${a.id}:reset`,
      agent: a.id,
      agentLabel: a.label,
      target: 'reset',
      kind: 'reset',
      file,
      format: fields[0].format,
      existed: !!found,
      prevContent: found?.content,
      nextContent: changes.length ? text : undefined,
      action: changes.length ? 'update-entry' : 'keep',
      changes,
      summary: `${mode === 'original' ? '恢复接入前配置' : '恢复原生模型默认值'} · ${displayPath(file)}`,
    };
    if (drift.length && !force)
      plan.conflicts.push({
        ...op,
        action: 'conflict',
        conflictReason: '字段已在外部修改',
        changes: drift.map((k) => `${k} 已被外部修改`),
      });
    else plan.ops.push(op);
  }
  if (!plan.conflicts.length) attachProfile(plan, a, snapshot, null);
  return plan;
}

export async function inspectAgent(env: NodeJS.ProcessEnv, a: AgentAdapter) {
  const snapshot = await loadProfile(env, a.id);
  const provider = a.provider;
  const main = a.env ?? provider;
  const text = main ? ((await readFileIfExists(main.file))?.content ?? '') : '';
  const route = provider?.model;
  const modelText =
    route && route.file !== main?.file ? ((await readFileIfExists(route.file))?.content ?? '') : text;
  const table = a.env
    ? readTable(text, 'json', a.env.envPath)
    : provider
      ? readTable(modelText, route?.format ?? provider.format, route?.path ?? [])
      : undefined;
  const keys: Record<string, [string, string]> = {
    'claude-code': ['ANTHROPIC_MODEL', ''],
    pi: ['defaultModel', 'defaultProvider'],
    codex: ['model', 'model_provider'],
    dsh: ['model', 'provider'],
    hermes: ['default', 'provider'],
    opencode: ['model', ''],
  };
  const [modelKey, providerKey] = keys[a.id] ?? ['', ''];
  const model = String(table?.[modelKey] ?? '');
  const active = a.id === 'opencode' ? model.split('/')[0] : String(table?.[providerKey] ?? '');
  const url = a.env
    ? String(table?.ANTHROPIC_BASE_URL ?? '')
    : provider
      ? extractEntryUrl(readTable(text, provider.format, provider.path))
      : undefined;
  let local = false;
  try {
    local = !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
  } catch {
    /* 自定义端点 */
  }
  const { state } = await readState(env);
  const managed =
    !!snapshot.profile || Object.keys(state.entries).some((k) => k.startsWith(`${a.id}:`) && !k.endsWith(':mcp'));
  const id = a.id === 'opencode' && model.startsWith('magpie/') ? model.slice(7) : model;
  const target = snapshot.profile?.server;
  if (target && (url === target || url === `${target}/v1`)) local = false;
  return { snapshot, model: id, active, url, local, managed };
}
