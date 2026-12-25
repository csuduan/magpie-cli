/**
 * CLI 端到端测试：子进程运行 .test-out/src/cli.js，用临时 HOME 与
 * MAGPIE_CLI_HOME，配一个假的 magpie 网关（/v1/models + hub）。
 * 覆盖 provider/路由主流程：init → sync(provider) → use(路由) →
 * status/doctor → unlink → restore。
 */
import { test, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as http from 'node:http';

const CLI = new URL('../src/cli.js', import.meta.url).pathname;
const KEY = 'e2e-key-abcdef';
const OK_KEY = `Bearer ${KEY}`;

let server: http.Server | undefined;
let gatewayPort = 0;

function startGateway(): Promise<number> {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const auth = req.headers['authorization'] ?? '';
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        if (auth !== OK_KEY) {
          res.statusCode = 401;
          res.end('unauthorized');
          return;
        }
        if (req.method === 'GET' && req.url === '/v1/models') {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ data: [{ id: 'glm-5' }, { id: 'claude-fable' }] }));
          return;
        }
        if (req.method === 'POST' && req.url?.startsWith('/mcp/magpie/hub/')) {
          const parsed = JSON.parse(body) as { method: string; id?: number };
          if (parsed.method === 'initialize') {
            res.setHeader('mcp-session-id', 's1');
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }));
            return;
          }
          if (parsed.method === 'notifications/initialized') {
            res.statusCode = 202;
            res.end();
            return;
          }
          if (parsed.method === 'tools/list') {
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { tools: [{ name: 'demo.tool' }] } }),
            );
            return;
          }
        }
        res.statusCode = 404;
        res.end();
      });
    });
    server.listen(0, '127.0.0.1', () => {
      gatewayPort = (server?.address() as { port: number }).port;
      resolve(gatewayPort);
    });
  });
}

afterEach(() => {
  server?.close();
  server = undefined;
});

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** 异步 spawn：绝不阻塞测试进程的事件循环（假网关需要持续响应子进程）。 */
function run(args: string[], home: string, cliHomeDir: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [CLI, ...args],
      {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          MAGPIE_CLI_HOME: cliHomeDir,
          MAGPIE_GATEWAY_KEY: KEY,
          MAGPIE_SERVER: `http://127.0.0.1:${gatewayPort}`,
        },
        timeout: 30_000,
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => resolve({ status: code ?? -1, stdout, stderr }));
  });
}

test('e2e：init → sync(provider) → use(路由) → status/doctor → unlink → restore', { timeout: 60_000 }, async () => {
  await startGateway();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-cli-e2e-'));
  const home = path.join(root, 'home');
  const cliHomeDir = path.join(root, 'mclih');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cliHomeDir, { recursive: true });

  try {
    // init（含默认模型，sync/use 会带上路由）
    let r = await run(['init', '--server', `127.0.0.1:${gatewayPort}`, '--model', 'claude-fable'], home, cliHomeDir);
    assert.equal(r.status, 0, r.stderr);
    const cfg = JSON.parse(fs.readFileSync(path.join(cliHomeDir, 'config.json'), 'utf8')) as { server: string; model: string };
    assert.equal(cfg.server, `http://127.0.0.1:${gatewayPort}`);
    assert.equal(cfg.model, 'claude-fable');

    // 准备各 agent 环境
    fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.config', 'opencode', 'opencode.json'),
      ['{', '  // opencode 配置', '  "theme": "dark"', '}'].join('\n'),
    );
    fs.mkdirSync(path.join(home, '.gemini'), { recursive: true });
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'approval_policy = "on-request"\n');
    fs.mkdirSync(path.join(home, '.pi', 'agent'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.pi', 'agent', 'models.json'),
      ['{', '  // pi 模型配置', '  "providers": {', '    "builtin": {"api": "openai-completions"}', '  }', '}'].join('\n'),
    );
    fs.writeFileSync(path.join(home, '.pi', 'agent', 'settings.json'), '{\n  "theme": "dark"\n}\n');
    fs.mkdirSync(path.join(home, '.dsh'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.dsh', 'settings.yaml'),
      ['ui-onboarding:', '  welcomeNoticeVersion: 2026-08-13.1', 'llm-pi-ai:', '  providers:', '    kimi-coding:', '      apiKeyEnv: KIMI_CODING_API_KEY', ''].join('\n'),
    );
    fs.mkdirSync(path.join(home, '.hermes'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.hermes', 'config.yaml'),
      ['# Hermes 配置', 'providers:', '  openrouter:', '    base_url: https://openrouter.ai/api/v1', '    key_env: OPENROUTER_API_KEY', ''].join('\n'),
    );

    const agents = ['claude-code', 'pi', 'dsh', 'hermes', 'codex', 'opencode'];
    const each = async (args: string[]) => {
      let last: RunResult | undefined;
      for (const id of agents) {
        last = await run([...args, '--agent', id], home, cliHomeDir);
        assert.equal(last.status, 0, `${id}: ${last.stderr}`);
      }
      return last!;
    };
    assert.equal((await run(['sync', '--yes'], home, cliHomeDir)).status, 2, '多个目标不推断');
    // dry-run：provider 预览，无冲突
    r = await each(['sync', '--dry-run']);
    assert.equal(r.status, 0, `stdout=${r.stdout} stderr=${r.stderr}`);
    assert.ok(r.stdout.includes('provider'), r.stdout);
    assert.ok(!fs.existsSync(path.join(home, '.claude', 'settings.json')), 'dry-run 不落盘');

    // sync：provider 接入 + 默认模型（config.model=claude-fable 一并写路由）
    r = await each(['sync', '--force', '--yes']);
    assert.equal(r.status, 0, `stderr=${r.stderr}`);
    assert.ok(r.stdout.includes('✓ 完成'));

    // claude settings.json：env 键（provider + 全档位路由）
    const cc = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')) as {
      env: Record<string, string>;
    };
    assert.equal(cc.env.ANTHROPIC_BASE_URL, `http://127.0.0.1:${gatewayPort}`);
    assert.equal(cc.env.ANTHROPIC_AUTH_TOKEN, KEY);
    assert.equal(cc.env.ANTHROPIC_MODEL, 'claude-fable');
    assert.equal(cc.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'claude-fable');

    // opencode：provider 块 + 模型键，注释保留
    const oc = fs.readFileSync(path.join(home, '.config', 'opencode', 'opencode.json'), 'utf8');
    assert.ok(oc.includes('// opencode 配置'));
    assert.ok(oc.includes('"theme": "dark"'));
    const ocParsed = JSON.parse(oc.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')) as {
      provider: { magpie: { options: { baseURL: string; apiKey: string }; models: Record<string, unknown> } };
      model: string;
    };
    assert.equal(ocParsed.provider.magpie.options.baseURL, `http://127.0.0.1:${gatewayPort}/v1`);
    assert.equal(ocParsed.provider.magpie.options.apiKey, KEY);
    assert.ok(ocParsed.provider.magpie.models['glm-5'] !== undefined, '远程模型列表应写入 provider.models');
    assert.equal(ocParsed.model, 'magpie/claude-fable');

    // codex：provider 表 + 根表模型键
    const codex = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
    assert.ok(codex.includes('[model_providers.magpie]'));
    assert.ok(codex.includes(`base_url = "http://127.0.0.1:${gatewayPort}/v1"`));
    assert.ok(codex.includes('model = "claude-fable"'));
    assert.ok(codex.includes('model_provider = "magpie"'));
    const firstHeader = codex.indexOf('[');
    assert.ok(codex.indexOf('model = "claude-fable"') < firstHeader, '根表键在表头之前');

    // pi：models.json 表（凭据走 $ENV 引用）+ settings.json 路由键
    const piRaw = fs.readFileSync(path.join(home, '.pi', 'agent', 'models.json'), 'utf8');
    assert.ok(piRaw.includes('// pi 模型配置'));
    const piParsed = JSON.parse(piRaw.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')) as {
      providers: { magpie: { baseUrl: string; api: string; apiKey: string; models: { id: string }[] }; builtin: unknown };
    };
    assert.equal(piParsed.providers.magpie.baseUrl, `http://127.0.0.1:${gatewayPort}/v1`);
    assert.equal(piParsed.providers.magpie.api, 'openai-completions');
    assert.equal(piParsed.providers.magpie.apiKey, '$MAGPIE_GATEWAY_KEY', 'pi 不落盘，引用环境变量');
    assert.ok(piParsed.providers.magpie.models.some((m) => m.id === 'glm-5'));
    const piSettings = JSON.parse(fs.readFileSync(path.join(home, '.pi', 'agent', 'settings.json'), 'utf8')) as {
      theme: string; defaultProvider: string; defaultModel: string;
    };
    assert.equal(piSettings.theme, 'dark');
    assert.equal(piSettings.defaultProvider, 'magpie');
    assert.equal(piSettings.defaultModel, 'claude-fable');

    // dsh：settings.yaml 表 + agent-default-model 路由
    const dsh = fs.readFileSync(path.join(home, '.dsh', 'settings.yaml'), 'utf8');
    assert.ok(dsh.includes('welcomeNoticeVersion'));
    assert.ok(dsh.includes('KIMI_CODING_API_KEY'));
    assert.ok(dsh.includes('apiKeyEnv: MAGPIE_GATEWAY_KEY'), 'dsh 引用环境变量，不落盘');
    assert.ok(dsh.includes(`baseURL: "http://127.0.0.1:${gatewayPort}/v1"`));
    assert.ok(dsh.includes('agent-default-model:'));
    assert.ok(dsh.includes('provider: magpie'));
    assert.ok(dsh.includes('model: claude-fable'));

    // hermes：config.yaml 表（无模型列表，路由指向 magpie）
    const hermes = fs.readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8');
    assert.ok(hermes.includes('# Hermes 配置'));
    assert.ok(hermes.includes('OPENROUTER_API_KEY'));
    assert.ok(hermes.includes(`base_url: "http://127.0.0.1:${gatewayPort}/v1"`));
    assert.ok(hermes.includes('key_env: MAGPIE_GATEWAY_KEY'));
    assert.ok(hermes.includes('provider: magpie'));
    assert.ok(hermes.includes('default: claude-fable'));

    // status --probe：hub 应可用
    r = await run(['status', '--probe'], home, cliHomeDir);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes('hub 可用'));

    // models
    r = await run(['models'], home, cliHomeDir);
    assert.equal(r.status, 0);
    assert.ok(r.stdout.includes('claude-fable'));

    // use：切换路由到 glm-5
    r = await each(['use', 'glm-5', '--yes']);
    assert.equal(r.status, 0, r.stderr);
    const cc2 = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')) as {
      env: Record<string, string>;
    };
    assert.equal(cc2.env.ANTHROPIC_MODEL, 'glm-5');
    const oc2Raw = fs.readFileSync(path.join(home, '.config', 'opencode', 'opencode.json'), 'utf8');
    assert.ok(oc2Raw.includes('// opencode 配置'), 'use 之后注释仍在');
    const oc2 = JSON.parse(oc2Raw.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')) as {
      model: string;
    };
    assert.equal(oc2.model, 'magpie/glm-5');

    // use 之后：pi/dsh/hermes 的路由键同步切换
    const piSettings2 = JSON.parse(fs.readFileSync(path.join(home, '.pi', 'agent', 'settings.json'), 'utf8')) as {
      defaultModel: string;
    };
    assert.equal(piSettings2.defaultModel, 'glm-5');
    const dsh2 = fs.readFileSync(path.join(home, '.dsh', 'settings.yaml'), 'utf8');
    assert.ok(dsh2.includes('model: glm-5'), 'dsh 路由切到 glm-5');
    const hermes2 = fs.readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8');
    assert.ok(hermes2.includes('default: glm-5'), 'hermes 路由切到 glm-5');

    // doctor：无冲突无异常 → 0
    r = await run(['doctor'], home, cliHomeDir);
    assert.equal(r.status, 0, `stderr=${r.stderr} stdout=${r.stdout}`);

    // unlink --yes：全部移除
    r = await each(['unlink', '--yes']);
    assert.equal(r.status, 0, r.stderr);
    const ocAfter = fs.readFileSync(path.join(home, '.config', 'opencode', 'opencode.json'), 'utf8');
    assert.ok(!ocAfter.includes('magpie'));
    assert.ok(ocAfter.includes('// opencode 配置')); // 注释还在
    const ccAfter = fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8');
    assert.ok(!ccAfter.includes('ANTHROPIC_BASE_URL'));
    const codexAfter = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
    assert.ok(!codexAfter.includes('magpie'));

    // pi/dsh/hermes unlink：条目与路由键移除，既有内容保留
    const piAfter = fs.readFileSync(path.join(home, '.pi', 'agent', 'models.json'), 'utf8');
    assert.ok(!piAfter.includes('magpie'));
    assert.ok(piAfter.includes('builtin'));
    const piSettingsAfter = fs.readFileSync(path.join(home, '.pi', 'agent', 'settings.json'), 'utf8');
    assert.ok(!piSettingsAfter.includes('defaultProvider'));
    assert.ok(piSettingsAfter.includes('"theme": "dark"'));
    const dshAfter = fs.readFileSync(path.join(home, '.dsh', 'settings.yaml'), 'utf8');
    assert.ok(!dshAfter.includes('magpie'));
    assert.ok(dshAfter.includes('kimi-coding'));
    assert.ok(dshAfter.includes('welcomeNoticeVersion'));
    const hermesAfter = fs.readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8');
    assert.ok(!hermesAfter.includes('magpie'));
    assert.ok(hermesAfter.includes('openrouter'));
    assert.ok(hermesAfter.includes('# Hermes 配置'));

    // restore 最近一份备份：条目回来了
    r = await run(['backups'], home, cliHomeDir);
    assert.equal(r.status, 0);
    const idMatch = /(\d{8}T\d{6}\.\d{3}Z-[a-z0-9]+)/.exec(r.stdout);
    assert.ok(idMatch !== null, `backups 输出里应有 id：${r.stdout}`);
    r = await run(['restore', idMatch[1], '--yes'], home, cliHomeDir);
    assert.equal(r.status, 0, r.stderr);
    const ocRestored = fs.readFileSync(path.join(home, '.config', 'opencode', 'opencode.json'), 'utf8');
    assert.ok(ocRestored.includes('magpie'));
    const piRestored = fs.readFileSync(path.join(home, '.pi', 'agent', 'models.json'), 'utf8');
    assert.ok(!piRestored.includes('magpie'), '还原 OpenCode 不影响 pi');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('e2e：非交互终端缺 --yes 时取消', { timeout: 30_000 }, async () => {
  await startGateway();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-cli-e2e2-'));
  const home = path.join(root, 'home');
  const cliHomeDir = path.join(root, 'mclih');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'model = "gpt"\n');
  fs.mkdirSync(cliHomeDir, { recursive: true });
  try {
    const r = await run(['sync'], home, cliHomeDir); // 无 --yes，非 TTY
    assert.equal(r.status, 1);
    assert.ok((r.stderr + r.stdout).includes('--yes'));
    // 文件未被改动
    assert.equal(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8'), 'model = "gpt"\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('e2e：缺密钥时给出明确指引', { timeout: 30_000 }, async () => {
  await startGateway();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-cli-e2e3-'));
  const home = path.join(root, 'home');
  const cliHomeDir = path.join(root, 'mclih');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cliHomeDir, { recursive: true });
  try {
    const r = await new Promise<RunResult>((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, 'status'], {
        env: { PATH: process.env.PATH, HOME: home, MAGPIE_CLI_HOME: cliHomeDir, MAGPIE_SERVER: `http://127.0.0.1:${gatewayPort}` },
        timeout: 30_000,
      });
      let stderr = '';
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
      child.on('error', reject);
      child.on('close', (code) => resolve({ status: code ?? -1, stdout: '', stderr }));
    });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes('MAGPIE_GATEWAY_KEY'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
