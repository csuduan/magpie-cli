import { test, beforeEach, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { planSync, planUnlink } from '../src/plan.js';
import { applyPlan, recordApplied } from '../src/apply.js';
import { listBackups, pruneBackups, createBackup, restoreBackup, loadManifest } from '../src/backup.js';
import { readState } from '../src/state.js';
import { readFileIfExists } from '../src/fsx.js';
import { normalizeServer, resolveSettings } from '../src/config.js';
import { canonicalHash } from '../src/canon.js';
import { setTomlEntries, removeTomlEntries } from '../src/toml.js';
import { getYamlTable } from '../src/yaml.js';
import type { MagpieCliConfig } from '../src/config.js';
import type { Plan } from '../src/plan.js';

let root: string;
let home: string;
let cliHomeDir: string;
let env: NodeJS.ProcessEnv;

const KEY_A = 'test-key-aaaaaaaa';
const KEY_B = 'test-key-bbbbbbbbb';
const SERVER = 'http://nas.test:3425';
const MODELS = ['glm-5', 'claude-fable', 'group/smart-glm[1m]'];

function settings(key = KEY_A) {
  return resolveSettings({ server: SERVER, key }, {}, {});
}

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function read(file: string): string {
  return (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-cli-plan-'));
  home = path.join(root, 'home');
  cliHomeDir = path.join(root, 'mclih');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cliHomeDir, { recursive: true });
  env = { HOME: home, MAGPIE_CLI_HOME: cliHomeDir };
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const emptyConfig: MagpieCliConfig = {};

test('planSync：claude env 键（provider）写入 settings.json 并记账', async () => {
  const settingsFile = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  write(settingsFile, '{\n  "model": "x",\n  "permissions": {"allow": []}\n}\n');

  const plan = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['claude-code'], includeProviders: true },
  );
  const envOp = plan.ops.find((o) => o.target === 'env');
  assert.ok(envOp !== undefined);
  assert.equal(envOp.action, 'update-entry');

  const outcome = await applyPlan(env, plan, 'test-env');
  await recordApplied(env, outcome.applied, outcome.backupId);

  const parsed = JSON.parse(read(settingsFile)) as {
    env: Record<string, string>;
    model: string;
    permissions?: { allow?: unknown[] };
  };
  assert.equal(parsed.env.ANTHROPIC_BASE_URL, SERVER);
  assert.equal(parsed.env.ANTHROPIC_AUTH_TOKEN, KEY_A);
  assert.equal(parsed.model, 'x'); // 用户自己的顶层 model 未被触碰
  assert.ok(parsed.permissions?.allow !== undefined);

  const { state } = await readState(env);
  assert.ok(state.entries['claude-code:env:ANTHROPIC_BASE_URL'] !== undefined);
  assert.ok(state.entries['claude-code:env:ANTHROPIC_AUTH_TOKEN'] !== undefined);
});

test('planSync：use 模型 → claude 全档位 env 键', async () => {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const settingsFile = path.join(home, '.claude', 'settings.json');
  write(settingsFile, '{}');

  const plan = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['claude-code'], includeProviders: true, model: 'group/smart-glm[1m]' },
  );
  const outcome = await applyPlan(env, plan, 'use');
  await recordApplied(env, outcome.applied, outcome.backupId);

  const parsed = JSON.parse(read(settingsFile)) as { env: Record<string, string> };
  assert.equal(parsed.env.ANTHROPIC_BASE_URL, SERVER);
  assert.equal(parsed.env.ANTHROPIC_AUTH_TOKEN, KEY_A);
  for (const k of ['ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) {
    assert.equal(parsed.env[k], 'group/smart-glm[1m]', k);
  }
  // 幂等
  const again = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['claude-code'], includeProviders: true, model: 'group/smart-glm[1m]' },
  );
  assert.equal(again.hasChanges, false);
});

test('planSync：opencode provider 块 + 模型键链式写入同一文件', async () => {
  const ocFile = path.join(home, '.config', 'opencode', 'opencode.json');
  fs.mkdirSync(path.dirname(ocFile), { recursive: true });
  write(ocFile, ['{', '  // 注释', '  "theme": "dark"', '}'].join('\n'));

  const plan = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['opencode'], includeProviders: true, model: 'glm-5' },
  );
  // 两个 op：provider + model，同一文件（文件已存在但条目不存在 → create-entry）
  const provOp = plan.ops.find((o) => o.target === 'provider');
  const modelOp = plan.ops.find((o) => o.target === 'model');
  assert.ok(provOp !== undefined);
  assert.ok(modelOp !== undefined);
  assert.equal(provOp.action, 'create-entry');
  assert.equal(modelOp.action, 'create-entry');

  const outcome = await applyPlan(env, plan, 'use-oc');
  await recordApplied(env, outcome.applied, outcome.backupId);

  const text = read(ocFile);
  assert.ok(text.includes('// 注释'), '注释保留');
  // 文件是 JSONC（带注释），去掉注释行后再 JSON.parse
  const parsed = JSON.parse(text.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')) as {
    theme: string;
    provider: { magpie: { options: { baseURL: string; apiKey: string }; models: Record<string, unknown> } };
    model: string;
  };
  assert.equal(parsed.theme, 'dark');
  assert.equal(parsed.provider.magpie.options.baseURL, `${SERVER}/v1`);
  assert.equal(parsed.provider.magpie.options.apiKey, KEY_A);
  assert.ok(parsed.provider.magpie.models['group/smart-glm[1m]'] !== undefined);
  assert.equal(parsed.model, 'magpie/glm-5');

  // 二次规划全 keep
  const again = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['opencode'], includeProviders: true, model: 'glm-5' },
  );
  assert.equal(again.hasChanges, false);
});

test('planSync：codex provider 表 + 根表模型键（TOML）', async () => {
  const tomlFile = path.join(home, '.codex', 'config.toml');
  fs.mkdirSync(path.dirname(tomlFile), { recursive: true });
  write(tomlFile, [
    '# Codex 全局配置',
    'model = "gpt-5.1"',
    '',
    '[mcp_servers.filesystem]',
    'command = "npx"',
    '',
  ].join('\n'));

  // 用户自己的 model：直接 use 会冲突
  const conflict = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['codex'], includeProviders: true, model: 'glm-5' },
  );
  const modelConflict = conflict.conflicts.find((o) => o.target === 'model');
  assert.ok(modelConflict !== undefined, '用户手写的 model 应冲突');

  const plan = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['codex'], includeProviders: true, model: 'glm-5', force: true },
  );
  const outcome = await applyPlan(env, plan, 'use-codex');
  await recordApplied(env, outcome.applied, outcome.backupId);

  const text = read(tomlFile);
  assert.ok(text.includes('# Codex 全局配置'));
  assert.ok(text.includes('[model_providers.magpie]'));
  assert.ok(text.includes(`base_url = "${SERVER}/v1"`));
  assert.ok(text.includes('env_key = "MAGPIE_GATEWAY_KEY"'));
  assert.ok(text.includes('model = "glm-5"'));
  assert.ok(text.includes('model_provider = "magpie"'));
  assert.ok(text.includes('[mcp_servers.filesystem]'), '原有表保留');
  // 根表键必须仍位于任何表头之前（TOML 语法要求）
  const firstHeader = text.indexOf('[');
  const modelLine = text.indexOf('model = "glm-5"');
  assert.ok(modelLine < firstHeader, '根表键必须在首个表头之前');

  const again = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['codex'], includeProviders: true, model: 'glm-5' },
  );
  assert.equal(again.hasChanges, false);
});

test('planSync：无远程模型列表时 opencode 被跳过', async () => {
  fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
  const plan = await planSync(
    { env, config: emptyConfig, settings: settings() },
    { agents: ['opencode'], includeProviders: true },
  );
  assert.ok(plan.skipped.some((s) => s.id === 'opencode' && s.reason.includes('模型列表')));
  assert.equal(plan.ops.length, 0);
});

test('planSync：默认不含 MCP；--mcp 显式开启', async () => {
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  const plan = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['codex'], includeProviders: true },
  );
  assert.ok(plan.ops.every((o) => o.target !== 'mcp'));

  const withMcp = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['codex'], includeProviders: false, includeMcp: true },
  );
  assert.ok(withMcp.ops.some((o) => o.target === 'mcp'));
});

test('planUnlink：provider + 模型键 + env 键全部移除', async () => {
  // claude
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  write(path.join(home, '.claude', 'settings.json'), '{}');
  // opencode
  fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
  write(path.join(home, '.config', 'opencode', 'opencode.json'), '{"theme":"dark"}');
  // codex（无既有模型键，避免 setup 阶段所有权冲突——该场景在 codex 专项用例里覆盖）
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  write(path.join(home, '.codex', 'config.toml'), 'approval_policy = "on-request"\n');

  const setup = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { includeProviders: true, model: 'glm-5' },
  );
  const outcome = await applyPlan(env, setup, 'setup');
  await recordApplied(env, outcome.applied, outcome.backupId);

  const unlinkPlan = await planUnlink({ env, config: emptyConfig, settings: settings() }, {});
  assert.equal(unlinkPlan.conflicts.length, 0);
  assert.ok(unlinkPlan.ops.length >= 5);
  await applyPlan(env, unlinkPlan, 'unlink');
  await recordApplied(env, unlinkPlan.ops, outcome.backupId);

  const cc = JSON.parse(read(path.join(home, '.claude', 'settings.json'))) as { env?: Record<string, string> };
  assert.ok(cc.env === undefined || cc.env.ANTHROPIC_BASE_URL === undefined);
  const ocText = read(path.join(home, '.config', 'opencode', 'opencode.json'));
  assert.ok(!ocText.includes('magpie'));
  const codexText = read(path.join(home, '.codex', 'config.toml'));
  assert.ok(!codexText.includes('magpie'));
  assert.ok(!codexText.includes('model_provider'));

  const { state } = await readState(env);
  assert.equal(Object.keys(state.entries).length, 0, '记账应清空');
});

test('planSync：人工改过的 env 键冲突，--force 覆盖；轮换密钥走 update', async () => {
  const settingsFile = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  write(settingsFile, JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://manual:1' } }));

  const plan = await planSync(
    { env, config: emptyConfig, settings: settings() },
    { agents: ['claude-code'], includeProviders: true },
  );
  assert.equal(plan.conflicts.length, 1, '无记录的人工值应冲突');

  const forced = await planSync(
    { env, config: emptyConfig, settings: settings() },
    { agents: ['claude-code'], includeProviders: true, force: true },
  );
  await applyPlan(env, forced, 'test-env-force');
  await recordApplied(env, forced.ops.filter((o) => o.action !== 'keep'), 'b1');

  // 记账后再轮换密钥：应直接 update 而非冲突
  const rotated = await planSync(
    { env, config: emptyConfig, settings: settings(KEY_B) },
    { agents: ['claude-code'], includeProviders: true },
  );
  assert.equal(rotated.conflicts.length, 0);
  assert.equal(rotated.ops.find((o) => o.target === 'env')?.action, 'update-entry');
  await applyPlan(env, rotated, 'rotate');
  await recordApplied(env, rotated.ops.filter((o) => o.action !== 'keep'), 'b2');
  const after = JSON.parse(read(settingsFile)) as { env: Record<string, string> };
  assert.equal(after.env.ANTHROPIC_AUTH_TOKEN, KEY_B);
});

test('applyPlan：写入后校验失败 → 整体回滚 + 备份保留', async () => {
  const settingsFile = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  write(settingsFile, '{"existing": true}');
  const goodPlan = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['claude-code'], includeProviders: true },
  );
  assert.ok(goodPlan.ops.length >= 1);

  const badPlan: Plan = {
    ...goodPlan,
    ops: goodPlan.ops.map((op) => ({ ...op, nextContent: '{"env":Broken' })),
  };
  await assert.rejects(() => applyPlan(env, badPlan, 'rollback-test'), /回滚/);
  assert.equal(read(settingsFile), '{"existing": true}', '回滚后文件应与写前一致');
  assert.ok((await listBackups(env)).length >= 1);
});

test('applyPlan：计划与执行之间文件被外部改动 → 拒绝执行', async () => {
  const settingsFile = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  write(settingsFile, '{"existing": true}');
  const plan = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['claude-code'], includeProviders: true },
  );
  write(settingsFile, '{"tampered": true}');
  await assert.rejects(() => applyPlan(env, plan, 'drift'), /外部修改/);
});

test('planSync：claude-code 未检测到时被跳过；--agents 显式指定则新建', async () => {
  const plan = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { includeProviders: true },
  );
  assert.ok(plan.skipped.some((s) => s.id === 'claude-code' && s.reason.includes('未检测到')));

  const explicit = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['claude-code'], includeProviders: true },
  );
  const op = explicit.ops.find((o) => o.agent === 'claude-code');
  assert.ok(op !== undefined);
  assert.equal(op.action, 'create-file');
  await applyPlan(env, explicit, 'create-new');
  const created = JSON.parse(read(path.join(home, '.claude', 'settings.json'))) as Record<string, unknown>;
  assert.ok(created['env'] !== undefined);
});

test('TOML 根表：set/remove 语义', () => {
  const t = setTomlEntries('', [], { model: 'glm-5', model_provider: 'magpie' });
  assert.equal(t.text, 'model = "glm-5"\nmodel_provider = "magpie"\n');

  const withHeader = setTomlEntries(t.text, ['mcp_servers', 'x'], { command: 'npx' });
  const idx1 = withHeader.text.indexOf('model = "glm-5"');
  const idx2 = withHeader.text.indexOf('[mcp_servers.x]');
  assert.ok(idx1 < idx2, '根键仍在表头前');

  const removed = removeTomlEntries(withHeader.text, [], ['model', 'model_provider']);
  assert.ok(!removed.text.includes('model_provider'));
  assert.ok(removed.text.includes('[mcp_servers.x]'));
});

test('备份：创建/列出/裁剪/恢复（含删除新建文件）', async () => {
  const f1 = path.join(home, 'a.txt');
  write(f1, 'v1');
  const manifest = await createBackup(env, 'unit', [{ path: f1, existed: true, content: 'v1', mode: 0o644 }]);
  assert.equal(manifest.files[0].sha256.length, 64);

  const f2 = path.join(home, 'new.json');
  write(f2, '{}');
  const m2 = await createBackup(env, 'unit2', [{ path: f2, existed: false }]);
  await restoreBackup(env, m2.id);
  assert.equal(await readFileIfExists(f2), undefined);

  for (let i = 0; i < 12; i++) {
    await createBackup(env, `bulk-${i}`, [{ path: f1, existed: true, content: `v${i}`, mode: 0o644 }]);
  }
  const before = await listBackups(env);
  assert.ok(before.length >= 12);
  const removed = await pruneBackups(env, 5);
  assert.equal(removed.length, before.length - 5);
  const after = await listBackups(env);
  assert.equal(after.length, 5);
  const full = await loadManifest(env, after[0].id);
  assert.equal(full.files[0].path, f1);
  void canonicalHash;
});

test('normalizeServer：补协议、去尾斜杠、拒绝垃圾', () => {
  assert.equal(normalizeServer('nas.example:3425'), 'http://nas.example:3425');
  assert.equal(normalizeServer('http://x.y///'), 'http://x.y');
  assert.equal(normalizeServer('https://a.b/c'), 'https://a.b/c');
  assert.throws(() => normalizeServer('ftp://x'), /不合法/);
  assert.throws(() => normalizeServer(''), /不能为空/);
});

/* ---------------- pi ---------------- */

test('planSync：pi provider 表（models.json）+ 路由键（settings.json，跨文件不链式）', async () => {
  const piDir = path.join(home, '.pi', 'agent');
  fs.mkdirSync(piDir, { recursive: true });
  const modelsFile = path.join(piDir, 'models.json');
  write(modelsFile, ['{', '  // 自定义 provider', '  "providers": {', '    "builtin": {"api": "x"}', '  }', '}'].join('\n'));
  const settingsFile = path.join(piDir, 'settings.json');
  write(settingsFile, '{\n  "theme": "dark"\n}');

  const plan = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['pi'], includeProviders: true, model: 'glm-5' },
  );
  const provOp = plan.ops.find((o) => o.target === 'provider');
  const modelOp = plan.ops.find((o) => o.target === 'model');
  assert.ok(provOp !== undefined);
  assert.ok(modelOp !== undefined);
  assert.equal(provOp.file, modelsFile);
  assert.equal(modelOp.file, settingsFile, 'pi 的路由键落在 settings.json');
  assert.equal(provOp.action, 'create-entry');
  assert.equal(modelOp.action, 'create-entry');

  const outcome = await applyPlan(env, plan, 'pi-setup');
  await recordApplied(env, outcome.applied, outcome.backupId);

  const modelsText = read(modelsFile);
  assert.ok(modelsText.includes('// 自定义 provider'), '注释保留');
  assert.ok(modelsText.includes('builtin'), '既有 provider 保留');
  const modelsParsed = JSON.parse(modelsText.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')) as {
    providers: { magpie: { baseUrl: string; api: string; apiKey: string; models: { id: string }[] } };
  };
  assert.equal(modelsParsed.providers.magpie.baseUrl, `${SERVER}/v1`);
  assert.equal(modelsParsed.providers.magpie.api, 'openai-completions');
  assert.equal(modelsParsed.providers.magpie.apiKey, '$MAGPIE_GATEWAY_KEY', 'pi 用 $ENV 引用，不落盘');
  assert.ok(modelsParsed.providers.magpie.models.some((m) => m.id === 'group/smart-glm[1m]'));

  const settingsParsed = JSON.parse(read(settingsFile)) as { theme: string; defaultProvider: string; defaultModel: string };
  assert.equal(settingsParsed.theme, 'dark');
  assert.equal(settingsParsed.defaultProvider, 'magpie');
  assert.equal(settingsParsed.defaultModel, 'glm-5');

  // 幂等
  const again = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['pi'], includeProviders: true, model: 'glm-5' },
  );
  assert.equal(again.hasChanges, false);

  // unlink：两个文件都清干净
  const unlinkPlan = await planUnlink({ env, config: emptyConfig, settings: settings() }, { agents: ['pi'] });
  assert.equal(unlinkPlan.conflicts.length, 0);
  await applyPlan(env, unlinkPlan, 'pi-unlink');
  const afterModels = read(modelsFile);
  assert.ok(!afterModels.includes('magpie'));
  assert.ok(afterModels.includes('builtin'));
  const afterSettings = read(settingsFile);
  assert.ok(!afterSettings.includes('defaultProvider'));
  assert.ok(afterSettings.includes('"theme": "dark"'));
});

/* ---------------- dsh ---------------- */

test('planSync：dsh provider + 路由；外来路由键冲突 → force；reasoningEffort 保留；unlink 还原', async () => {
  const dshDir = path.join(home, '.dsh');
  fs.mkdirSync(dshDir, { recursive: true });
  const settingsYaml = path.join(dshDir, 'settings.yaml');
  write(
    settingsYaml,
    [
      'ui-onboarding:',
      '  welcomeNoticeVersion: 2026-08-13.1',
      'llm-pi-ai:',
      '  providers:',
      '    kimi-coding:',
      '      apiKeyEnv: KIMI_CODING_API_KEY',
      'agent-default-model:',
      '  provider: kimi-coding',
      '  model: k3-256k',
      '  reasoningEffort: high',
      '',
    ].join('\n'),
  );

  // 用户自己的路由键：use 应冲突
  const conflict = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['dsh'], includeProviders: true, model: 'glm-5' },
  );
  const modelConflict = conflict.conflicts.find((o) => o.target === 'model');
  assert.ok(modelConflict !== undefined, '手写的 agent-default-model 应冲突');
  assert.equal(conflict.ops.find((o) => o.target === 'provider')?.action, 'create-entry', 'provider 条目是新建，不冲突');

  const plan = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['dsh'], includeProviders: true, model: 'glm-5', force: true },
  );
  const outcome = await applyPlan(env, plan, 'dsh-use');
  await recordApplied(env, outcome.applied, outcome.backupId);

  const text = read(settingsYaml);
  assert.ok(text.includes('welcomeNoticeVersion'), '无关段落保留');
  assert.ok(text.includes('KIMI_CODING_API_KEY'), 'kimi provider 保留');
  const magpie = getYamlTable(text, ['llm-pi-ai', 'providers', 'magpie']) as Record<string, unknown>;
  assert.equal(magpie.apiKeyEnv, 'MAGPIE_GATEWAY_KEY', '凭据引用，不落盘');
  assert.equal(magpie.baseURL, `${SERVER}/v1`);
  const routing = getYamlTable(text, ['agent-default-model']) as Record<string, unknown>;
  assert.equal(routing.provider, 'magpie');
  assert.equal(routing.model, 'glm-5');
  assert.equal(routing.reasoningEffort, 'high', '同段其余键保留');

  const unlinkPlan = await planUnlink({ env, config: emptyConfig, settings: settings() }, { agents: ['dsh'] });
  assert.equal(unlinkPlan.conflicts.length, 0);
  await applyPlan(env, unlinkPlan, 'dsh-unlink');
  const after = read(settingsYaml);
  assert.ok(!after.includes('magpie'), 'magpie 全部移除');
  assert.ok(after.includes('kimi-coding'));
  const afterRouting = getYamlTable(after, ['agent-default-model']) as Record<string, unknown>;
  assert.deepEqual(afterRouting, { reasoningEffort: 'high' }, '只删 magpie 的键');
});

/* ---------------- hermes ---------------- */

test('planSync：hermes provider 无需模型列表；路由冲突 force；注释保留；unlink 摘除空段', async () => {
  const hermesDir = path.join(home, '.hermes');
  fs.mkdirSync(hermesDir, { recursive: true });
  const configFile = path.join(hermesDir, 'config.yaml');
  write(
    configFile,
    [
      '# Hermes 配置',
      'model:',
      '  default: openrouter/auto',
      '  provider: openrouter',
      '',
      'providers:',
      '  openrouter:',
      '    base_url: https://openrouter.ai/api/v1',
      '    key_env: OPENROUTER_API_KEY',
      '',
    ].join('\n'),
  );

  // 不带 gatewayModels：hermes 的 provider 不依赖远程列表，照常规划
  const noModels = await planSync(
    { env, config: emptyConfig, settings: settings() },
    { agents: ['hermes'], includeProviders: true },
  );
  assert.ok(noModels.ops.some((o) => o.agent === 'hermes' && o.target === 'provider'), '无模型列表也能写 provider');

  const plan = await planSync(
    { env, config: emptyConfig, settings: settings(), gatewayModels: MODELS },
    { agents: ['hermes'], includeProviders: true, model: 'glm-5', force: true },
  );
  const outcome = await applyPlan(env, plan, 'hermes-use');
  await recordApplied(env, outcome.applied, outcome.backupId);

  const text = read(configFile);
  assert.ok(text.includes('# Hermes 配置'), '注释保留');
  assert.ok(text.includes('OPENROUTER_API_KEY'), '既有 provider 保留');
  const magpie = getYamlTable(text, ['providers', 'magpie']) as Record<string, unknown>;
  assert.equal(magpie.base_url, `${SERVER}/v1`);
  assert.equal(magpie.key_env, 'MAGPIE_GATEWAY_KEY');
  const model = getYamlTable(text, ['model']) as Record<string, unknown>;
  assert.equal(model.provider, 'magpie');
  assert.equal(model['default'], 'glm-5');

  const unlinkPlan = await planUnlink({ env, config: emptyConfig, settings: settings() }, { agents: ['hermes'] });
  assert.equal(unlinkPlan.conflicts.length, 0);
  await applyPlan(env, unlinkPlan, 'hermes-unlink');
  const after = read(configFile);
  assert.ok(!after.includes('magpie'));
  assert.ok(after.includes('openrouter'));
  assert.ok(!after.split('\n').some((l) => l.startsWith('model:')), 'model 段清空后被摘除');
});

test('planSync：无远程模型列表时 pi/dsh 跳过、hermes 不跳过', async () => {
  fs.mkdirSync(path.join(home, '.pi', 'agent'), { recursive: true });
  fs.mkdirSync(path.join(home, '.dsh'), { recursive: true });
  fs.mkdirSync(path.join(home, '.hermes'), { recursive: true });
  fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });

  const plan = await planSync(
    { env, config: emptyConfig, settings: settings() },
    { includeProviders: true, model: 'glm-5' },
  );
  assert.ok(plan.skipped.some((s) => s.id === 'pi' && s.reason.includes('模型列表')));
  assert.ok(plan.skipped.some((s) => s.id === 'dsh' && s.reason.includes('模型列表')));
  assert.ok(plan.skipped.some((s) => s.id === 'opencode' && s.reason.includes('模型列表')));
  assert.ok(!plan.skipped.some((s) => s.id === 'hermes'), 'hermes 不依赖模型列表');
  assert.ok(plan.ops.some((o) => o.agent === 'hermes' && o.target === 'provider'));
  assert.ok(plan.ops.some((o) => o.agent === 'hermes' && o.target === 'model'));
});
