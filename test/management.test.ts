import { test, beforeEach, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import { commit, inspectAgent, prepareSync, selectAgent } from '../src/management.js';
import { resolveSettings } from '../src/config.js';
import { getYamlTable } from '../src/yaml.js';
import { getTomlTable } from '../src/toml.js';
import { getJsoncValue } from '../src/jsonc.js';
import { listBackups, pruneBackups } from '../src/backup.js';
import { Terminal } from '../src/terminal.js';
import { runTui } from '../src/tui.js';

let home: string;
let env: NodeJS.ProcessEnv;
let gateway: http.Server;
let status: number;
const cli = new URL('../src/cli.js', import.meta.url).pathname;
let models: string[];
const file = (name: string) => path.join(home, name);
const read = (name: string) => fs.readFileSync(file(name), 'utf8');
function write(name: string, text: string) {
  fs.mkdirSync(path.dirname(file(name)), { recursive: true });
  fs.writeFileSync(file(name), text);
}
function run(args: string[], expected = 0) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env, timeout: 10000 });
    let output = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (c) => (output += c));
    child.on('error', reject);
    child.on('close', (code) => {
      if (env.MAGPIE_GATEWAY_KEY && output.includes(env.MAGPIE_GATEWAY_KEY)) reject(new Error('预览泄露测试密钥'));
      else if (code !== expected) reject(new Error(`${args.join(' ')}: ${code} != ${expected}: ${output}`));
      else resolve(output);
    });
  });
}
beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-single-'));
  status = 200;
  models = ['group/one', 'two', 'three'];
  gateway = http.createServer((_req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
  });
  await new Promise<void>((r) => gateway.listen(0, '127.0.0.1', r));
  const port = (gateway.address() as { port: number }).port;
  env = {
    HOME: home,
    MAGPIE_CLI_HOME: file('.cli'),
    MAGPIE_SERVER: `http://127.0.0.1:${port}`,
    MAGPIE_GATEWAY_KEY: `fixture-${port}-private`,
  };
});
afterEach(() => {
  gateway.close();
  fs.rmSync(home, { recursive: true, force: true });
});

test('use 只改一个 Agent，dry-run、未知参数和批量参数不能写入', async () => {
  write('.pi/agent/settings.json', '{}');
  write('.hermes/config.yaml', '# untouched\n');
  const args = ['use', 'two', '--yes'];
  await run(args, 2);
  await run([...args, '--agents', 'pi,hermes'], 2);
  await run([...args, '--agent', 'pi', '--dryrun'], 2);
  await run([...args, '--agents', 'pi', '--dry-run']);
  assert.equal(fs.existsSync(file('.cli')), false);
  assert.equal(read('.pi/agent/settings.json'), '{}');
  await run([...args, '--agents', 'pi']);
  assert.equal(read('.hermes/config.yaml'), '# untouched\n');
  await run(['use', 'three', '--agent', 'hermes', '--yes']);
  await run(['sync', '--agent', 'pi', '--yes']);
  assert.equal(JSON.parse(read('.pi/agent/settings.json')).defaultModel, 'two');
  assert.equal(getYamlTable(read('.hermes/config.yaml'), ['model'])?.default, 'three');
});

test('离线恢复首次接入前的 Claude 配置，切换、裁剪、无关编辑后仍有效', async () => {
  const f = '.claude/settings.json';
  const original = {
    ANTHROPIC_BASE_URL: 'http://localhost:3425',
    ANTHROPIC_MODEL: 'nas/group/one',
    ANTHROPIC_AUTH_TOKEN: 'local-fixture',
    OTHER: 'keep',
  };
  write(f, JSON.stringify({ env: original }));
  await run(['use', 'two', '--yes'], 3);
  await run(['use', 'two', '--yes', '--force']);
  await run(['use', 'three', '--yes']);
  await pruneBackups(env, 1);
  const snap = '.cli/baselines/claude-code.json';
  assert.equal(fs.statSync(file(snap)).mode & 0o777, 0o600);
  assert.equal(fs.statSync(file(f)).mode & 0o777, 0o600);
  assert.ok(!read(snap).includes('OTHER'));
  write(f, JSON.stringify({ ...JSON.parse(read(f)), theme: 'new' }));
  delete env.MAGPIE_SERVER;
  delete env.MAGPIE_GATEWAY_KEY;
  await run(['reset', '--agent', 'claude-code', '--original', '--yes']);
  assert.deepEqual(JSON.parse(read(f)), { env: original, theme: 'new' });
  assert.equal(JSON.parse(read(snap)), null);
});

test('原生默认值只清理托管字段，遇外部编辑先阻止，强制后不扰其他配置', async () => {
  const f = '.dsh/settings.yaml';
  write(f, '# comment\nagent-default-model:\n  provider: other\n  model: old\n  reasoningEffort: high\n');
  await run(['use', 'two', '--force', '--yes']);
  const changed = read(f).replace('model: two', 'model: external');
  write(f, changed);
  await run(['reset', '--yes'], 3);
  assert.equal(read(f), changed);
  await run(['reset', '--force', '--yes']);
  assert.deepEqual(getYamlTable(read(f), ['agent-default-model']), { reasoningEffort: 'high' });
  assert.ok(read(f).includes('# comment'));
  assert.equal(getYamlTable(read(f), ['llm-pi-ai']), undefined);
});

test('同网关手工条目没有凭据记录也不能被 reset 删除', async () => {
  const f = '.hermes/config.yaml';
  const text = `providers:\n  magpie:\n    base_url: ${env.MAGPIE_SERVER}/v1\n    extra: keep\n`;
  write(f, text);
  await run(['reset', '--yes', '--force'], 1);
  assert.equal(read(f), text);
});

async function agentMenu(...steps: string[]) {
  const ui = new Terminal();
  ui.start = ui.stop = ui.busy = () => {};
  const screens: string[] = [];
  ui.message = async (title, lines) => {
    screens.push(title, ...lines);
    if (title !== '已完成') throw new Error(screens.join('\n'));
  };
  ui.choose = async (title, choices, context = [], options = {}) => {
    screens.push(title, ...context, choices.map((c) => c.id).join(','));
    const step = steps.shift();
    if (step === 'done' && options.checked) {
      options.checked.delete('three');
      return step;
    }
    assert.ok(step && choices.some((c) => c.id === step), `${title} 未找到 ${step}`);
    return step;
  };
  await runTui(env, ui);
  assert.deepEqual(steps, []);
  return screens.join('\n');
}

test('Claude 同步直接多选，默认模型仅从勾选项中选择，取消不写入，离线还原移除新增列表', async () => {
  const f = '.claude/settings.json';
  write(f, '{"theme":"dark","env":{"OTHER":"keep"}}');
  const start = ['claude-code', 'models', 'sync', 'done', 'two'];
  const end = ['back', 'back', 'quit'];
  const before = read(f);
  const screens = await agentMenu(...start, 'back', ...end);
  assert.match(screens, /^sync,model,back$/m);
  assert.match(screens, /选择要启用的模型/);
  assert.match(screens, /替换 \/model 内建列表：group\/one, two/);
  assert.equal(read(f), before);
  const applied = await agentMenu(...start, 'write', 'model', 'group/one', 'write', ...end);
  assert.equal(applied.match(/^group\/one,two$/gm)?.length, 2); // 同步和单独设置默认模型均只提供已勾选项。
  const config = () => JSON.parse(read(f));
  const picker = {
    replaceBuiltInOptions: true,
    options: [{ model: 'group/one', label: 'group/one' }, { model: 'two', label: 'two' }],
  };
  assert.deepEqual(config().modelPicker, picker);
  assert.equal(config().env.ANTHROPIC_MODEL, 'group/one');
  assert.equal(config().availableModels, undefined);
  models.push('new');
  await run(['use', 'two', '--yes']);
  assert.deepEqual(config().modelPicker, picker);
  assert.equal(config().env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'two');
  await run(['doctor']);
  models = ['new', 'three'];
  assert.match(await run(['sync', '--yes'], 1), /候选模型/);
  assert.deepEqual(config().modelPicker, picker);
  delete env.MAGPIE_SERVER;
  delete env.MAGPIE_GATEWAY_KEY;
  await run(['reset', '--original', '--yes']);
  assert.deepEqual(config(), JSON.parse(before));
});

test('Claude 同步保留有效默认模型，取消勾选原默认模型时要求重选', async () => {
  const f = '.claude/settings.json';
  write(f, '{}');
  const start = ['claude-code', 'models', 'sync', 'done'];
  const end = ['write', 'back', 'back', 'quit'];
  await run(['use', 'three', '--yes']);
  const changed = await agentMenu(...start, 'two', ...end);
  assert.match(changed, /原默认模型 three 不在所选列表中/);
  assert.equal(JSON.parse(read(f)).env.ANTHROPIC_MODEL, 'two');
  models = ['two', 'three'];
  const retained = await agentMenu(...start, ...end);
  assert.doesNotMatch(retained, /选择默认模型/);
  assert.deepEqual(JSON.parse(read(f)).modelPicker.options, [{ model: 'two', label: 'two' }]);
});

test('Claude modelPicker 全选随同步刷新，外部列表先确认，原值和非托管设置可还原', async () => {
  const f = '.claude/settings.json';
  const original = { options: [{ model: 'custom', label: '手动配置' }] };
  write(f, JSON.stringify({ modelPicker: original, availableModels: ['two'], env: { OTHER: 'keep' } }));
  const sync = ['sync', '--agent', 'claude-code'];
  const pick = [...sync, '--model-picker', 'all'];
  await run(['use', 'two', '--yes']);
  const before = read(f);
  assert.match(await run([...pick, '--yes'], 3), /modelPicker/);
  assert.match(await run([...pick, '--force', '--dry-run']), /replaceBuiltInOptions/);
  assert.equal(read(f), before);
  await run([...pick, '--force', '--yes']);
  const config = () => JSON.parse(read(f));
  assert.equal(config().modelPicker.options.length, 3);
  models.push('new', 'new');
  await run(['doctor'], 1);
  await run([...sync, '--model-only', '--model', 'three', '--yes']);
  assert.equal(config().modelPicker.options.length, 3);
  await run([...sync, '--yes']);
  assert.equal(config().modelPicker.options.length, 4);
  await run(['doctor']);
  write(f, JSON.stringify({ ...config(), theme: 'new', modelPicker: { options: [] } }));
  await run(['doctor'], 3);
  await run([...sync, '--yes'], 3);
  await run(['reset', '--original', '--yes'], 3);
  await run(['reset', '--original', '--force', '--yes']);
  assert.deepEqual(config(), { theme: 'new', modelPicker: original, availableModels: ['two'], env: { OTHER: 'keep' } });
});

test('CLI 候选列表校验、首次创建与原生还原', async () => {
  const f = '.claude/settings.json';
  const sync = ['sync', '--agent', 'claude-code', '--model', 'three', '--yes', '--model-picker'];
  await run([...sync, 'group/one,missing'], 1);
  await run([...sync, 'all', '--model-only'], 2);
  await run(['sync', '--agent', 'pi', '--model-picker', 'all', '--yes'], 2);
  assert.equal(fs.existsSync(file(f)), false);
  await run([...sync, 'group/one,two']);
  assert.equal(JSON.parse(read(f)).env.ANTHROPIC_MODEL, 'three');
  assert.equal(JSON.parse(read(f)).modelPicker.options.length, 2);
  await run(['reset', '--agent', 'claude-code', '--yes']);
  assert.equal(JSON.parse(read(f)).modelPicker, undefined);
});

for (const entry of ['cred', 'sync', 'model']) {
  test(`pi 首次接入 ${entry}：仅 CLI 保存密钥时可明确选择明文方式`, async () => {
    const key = env.MAGPIE_GATEWAY_KEY!;
    write('.cli/config.json', JSON.stringify({ server: env.MAGPIE_SERVER, key }));
    delete env.MAGPIE_GATEWAY_KEY;
    write('.pi/agent/settings.json', '{}');
    const steps = entry === 'cred' ? ['file', 'done', 'two'] : entry === 'sync' ? ['done', 'two', 'file'] : ['two', 'file'];
    const screens = await agentMenu('pi', 'models', entry, ...steps, 'write', 'back', 'back', 'quit');
    assert.ok(screens.includes('明文写入 models.json') && !screens.includes(key));
    const provider = JSON.parse(read('.pi/agent/models.json')).providers.magpie;
    assert.equal(provider.apiKey, key);
    assert.equal(fs.statSync(file('.pi/agent/models.json')).mode & 0o777, 0o600);
    if (entry !== 'model') assert.deepEqual(provider.models, [{ id: 'group/one' }, { id: 'two' }]);
    assert.equal(JSON.parse(read('.pi/agent/settings.json')).defaultModel, 'two');
    assert.equal(JSON.parse(read('.cli/baselines/pi.json')).preferences.literalKey, true);
    await run(['doctor', '--agent', 'pi']);
  });
}

test('pi 缺少环境变量时返回或取消预览不会写入凭据，CLI 也不会自动改用明文', async () => {
  write('.cli/config.json', JSON.stringify({ server: env.MAGPIE_SERVER, key: env.MAGPIE_GATEWAY_KEY }));
  delete env.MAGPIE_GATEWAY_KEY;
  write('.pi/agent/settings.json', '{}');
  await agentMenu('pi', 'models', 'model', 'two', 'back', 'sync', 'done', 'two', 'file', 'back', 'back', 'back', 'quit');
  await run(['use', 'two', '--agent', 'pi', '--yes'], 1);
  assert.equal(fs.existsSync(file('.pi/agent/models.json')), false);
  assert.equal(fs.existsSync(file('.cli/baselines/pi.json')), false);
  assert.equal(read('.pi/agent/settings.json'), '{}');
});

test('批量功能关闭后每次备份只涉及一个 Agent，pi 恢复两文件', async () => {
  const p = '.pi/agent/';
  write(p + 'settings.json', '{"defaultProvider":"other","defaultModel":"old","theme":"light"}');
  write(p + 'models.json', '{"providers":{"other":{}}}');
  await run(['use', 'two', '--force', '--yes']);
  write(p + 'settings.json', read(p + 'settings.json').replace('light', 'dark'));
  await run(['reset', '--original', '--yes']);
  assert.deepEqual(JSON.parse(read(p + 'settings.json')), {
    defaultProvider: 'other',
    defaultModel: 'old',
    theme: 'dark',
  });
  assert.deepEqual(JSON.parse(read(p + 'models.json')), { providers: { other: {} } });
});

test('鉴权失败、模型不存在时全程无写入，状态与体检不会报正常', async () => {
  write('.pi/agent/settings.json', '{}');
  status = 401;
  for (const id of ['claude-code', 'hermes', 'pi']) await run(['sync', '--agent', id, '--yes', '--force'], 1);
  await run(['use', 'two', '--yes'], 1);
  await run(['doctor'], 1);
  assert.equal(
    JSON.parse(await run(['status', '--json'])).agents.find((a: { id: string }) => a.id === 'pi').state,
    'error',
  );
  status = 200;
  await run(['use', 'missing', '--yes'], 1);
  assert.equal(fs.existsSync(file('.cli')), false);
  assert.equal(read('.pi/agent/settings.json'), '{}');
});

test('MCP、模型和 provider 合并为一个最终文件，Codex 使用 responses', async () => {
  for (const id of ['codex', 'opencode']) {
    await run(['sync', '--agent', id, '--model', 'two', '--mcp', '--yes']);
    const backup = (await listBackups(env))[0];
    assert.equal(backup.fileCount, 2); // Agent 文件 + 原始快照
  }
  const toml = read('.codex/config.toml');
  assert.equal(getTomlTable(toml, ['model_providers', 'magpie'])?.wire_api, 'responses');
  assert.equal(getTomlTable(toml, [])?.model, 'two');
  assert.ok(getTomlTable(toml, ['mcp_servers', 'magpie']));
  const oc = read('.config/opencode/opencode.json');
  assert.ok(getJsoncValue(oc, ['provider', 'magpie']));
  assert.equal(getJsoncValue(oc, ['model']), 'magpie/two');
  assert.ok(getJsoncValue(oc, ['mcp', 'magpie']));
  await run(['reset', '--agent', 'codex', '--yes']);
  assert.ok(getTomlTable(read('.codex/config.toml'), ['mcp_servers', 'magpie']));
});

test('接入 Claude Code 时顺带清空外来模型覆盖键，--model-only 保留，恢复接入前可还原', async () => {
  const f = '.claude/settings.json';
  const original = {
    ANTHROPIC_BASE_URL: 'http://localhost:3425',
    ANTHROPIC_AUTH_TOKEN: 'local-fixture',
    ANTHROPIC_MODEL: 'nas/one',
    CLAUDE_CODE_MODEL_CAPABILITIES: 'claude-x=effort',
    ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'claude-haiku-5-5',
    KEEP: 'mine',
  };
  write(f, JSON.stringify({ env: original }));
  await run(['use', 'two', '--agent', 'claude-code', '--yes'], 3);
  await run(['use', 'two', '--agent', 'claude-code', '--yes', '--force']);
  let envNow = JSON.parse(read(f)).env;
  assert.equal(envNow.ANTHROPIC_MODEL, 'two');
  assert.equal('CLAUDE_CODE_MODEL_CAPABILITIES' in envNow, false);
  assert.equal('ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME' in envNow, false);
  assert.equal(envNow.KEEP, 'mine');
  write(f, JSON.stringify({ env: { ...envNow, ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'claude-sonnet-5-6' } }));
  await run(['sync', '--agent', 'claude-code', '--model-only', '--model', 'three', '--yes']);
  assert.equal(JSON.parse(read(f)).env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME, 'claude-sonnet-5-6');
  const modelOnlyOut = await run(['sync', '--agent', 'claude-code', '--model-only', '--model', 'three', '--dry-run']);
  assert.ok(!modelOnlyOut.includes('清空外来模型覆盖'));
  const plainOut = await run(['sync', '--agent', 'claude-code', '--dry-run']);
  assert.ok(plainOut.includes('ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 清空外来模型覆盖'));
  await run(['sync', '--agent', 'claude-code', '--yes']);
  assert.equal('ANTHROPIC_DEFAULT_SONNET_MODEL_NAME' in JSON.parse(read(f)).env, false);
  delete env.MAGPIE_SERVER;
  delete env.MAGPIE_GATEWAY_KEY;
  await run(['reset', '--agent', 'claude-code', '--original', '--yes']);
  // SONNET_NAME 在首次被清空时才进入快照，其「接入前原值」即当时的外来值，也会被还原。
  assert.deepEqual(JSON.parse(read(f)).env, { ...original, ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'claude-sonnet-5-6' });
});

test('可见列表与候选模型按 Agent 保存，sync 不会抹掉，模型漂移可检测', async () => {
  const settings = resolveSettings({}, {}, env);
  for (const id of ['pi', 'claude-code']) {
    const a = selectAgent(env, {}, [id]);
    const current = await inspectAgent(env, a);
    const prefs = id === 'pi' ? { model: 'two', models: ['two'] } : { model: 'two', pickerModels: 'all' as const };
    const plan = await prepareSync(env, {}, settings, a, current.snapshot, prefs);
    await commit(env, {}, plan, 'test');
    await run(['sync', '--agent', id, '--yes']);
  }
  assert.deepEqual(JSON.parse(read('.pi/agent/models.json')).providers.magpie.models, [{ id: 'two' }]);
  // 档位不再单独设置：各档位键跟随默认模型（官方习惯）。
  assert.equal(JSON.parse(read('.claude/settings.json')).env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'two');
  assert.equal(JSON.parse(read('.claude/settings.json')).modelPicker.options.length, 3);
  await run(['doctor']);
  write('.pi/agent/settings.json', read('.pi/agent/settings.json').replace('two', 'three'));
  await run(['doctor', '--agent', 'pi'], 3);
});

test('自定义路径中 provider 与模型同文件，切换路径后拒绝原始还原', async () => {
  const alt = file('custom.toml');
  write('.cli/config.json', JSON.stringify({ agents: { codex: { file: alt } } }));
  await run(['use', 'two', '--agent', 'codex', '--yes']);
  assert.equal(getTomlTable(read('custom.toml'), [])?.model, 'two');
  assert.equal(fs.existsSync(file('.codex/config.toml')), false);
  write('.cli/config.json', '{}');
  await run(['reset', '--agent', 'codex', '--original', '--yes'], 1);
  assert.equal(getTomlTable(read('custom.toml'), [])?.model, 'two');
});
