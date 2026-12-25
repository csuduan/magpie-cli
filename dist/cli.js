#!/usr/bin/env node
import { CliError, EXIT, fail, say, usageError } from './ui.js';
import { VERSION, NAME } from './version.js';
import { runInit } from './commands/init.js';
import { runSync } from './commands/sync.js';
import { runStatus } from './commands/status.js';
import { runRestore, runBackups } from './commands/restore.js';
import { runUnlink } from './commands/unlink.js';
import { runDoctor } from './commands/doctor.js';
import { runModels, runUse } from './commands/models.js';
import {} from './commands/util.js';
const HELP = `${NAME} ${VERSION} — 单 Agent 网关配置管理

  magpie-cli                            打开交互菜单（也可用 tui）
  magpie-cli init --server <地址>       设置网关；建议设置 MAGPIE_GATEWAY_KEY
  magpie-cli models                     查看模型
  magpie-cli use <模型> --agent pi      接入或切换该 Agent，并记住选择
  magpie-cli sync --agent pi            按该 Agent 的偏好刷新（--model 可改默认模型）
  magpie-cli sync --agent claude-code --model-picker all   用网关模型替换 /model 内建列表（也可指定 id1,id2）
  magpie-cli reset --agent pi           还原原生模型默认配置（别名 unlink）
  magpie-cli reset --agent pi --original 恢复接入前配置
  magpie-cli status [--json] [--probe]  查看状态；--probe 额外探测 MCP
  magpie-cli doctor [--agent pi]        检查网关、配置、模型和备份
  magpie-cli backups [--prune N]        查看或裁剪普通备份
  magpie-cli restore <id>               整文件恢复，不等于单 Agent 字段还原

写操作一次只选一个 Agent；仅检测到一个可用目标时可省略 --agent。
  --dry-run 只预览    --yes 确认    --force 明确覆盖冲突（仅 sync/use/reset）
  sync: --mcp / --no-mcp / --no-providers；sync/use: --model-only 仅限 Claude 主档位，--literal-key 仅限 pi（明文写密钥）
  网关：--server / MAGPIE_SERVER；密钥：--key / MAGPIE_GATEWAY_KEY
  Claude Code、OpenCode、MCP 和选择明文方式的 pi 会将凭据写入目标文件。其余方式需启动环境变量。
  接入 Claude Code 时顺带清空第三方模型覆盖键（CLAUDE_CODE_MODEL_CAPABILITIES 等，预览可见，「恢复接入前配置」可还原）。
  Agent: claude-code, codex, opencode, pi, dsh, hermes；gemini 仅 MCP。`;
const target = 'agent agents';
const write = `${target} yes dry-run force`;
const network = 'server key';
const flagsFor = {
    init: `${network} save-key model`,
    sync: `${network} ${write} model model-only model-picker literal-key mcp no-mcp no-providers`,
    use: `${network} ${write} model-only literal-key`,
    models: network,
    status: `${network} ${target} json probe`,
    doctor: `${network} ${target} probe`,
    unlink: `${write} original`,
    reset: `${write} original`,
    backups: 'prune',
    restore: 'yes list',
    tui: '',
};
function parseArgs(argv) {
    const positionals = [];
    const flags = {};
    for (let i = 0; i < argv.length; i++) {
        const tok = argv[i];
        if (tok === '--') {
            positionals.push(...argv.slice(i + 1));
            break;
        }
        if (!tok.startsWith('-')) {
            positionals.push(tok);
            continue;
        }
        if (!tok.startsWith('--'))
            throw usageError(`未知选项：${tok}`);
        const [name, ...rest] = tok.slice(2).split('=');
        if (!name || name in flags)
            throw usageError(`重复或无效选项：--${name}`);
        if (['agent', 'agents', 'model', 'model-picker', 'server', 'key', 'prune'].includes(name)) {
            const arg = rest.length ? rest.join('=') : argv[++i];
            if (!arg?.trim() || arg.startsWith('--'))
                throw usageError(`--${name} 缺少参数`);
            flags[name] = arg;
        }
        else {
            if (rest.length)
                throw usageError(`--${name} 不接受参数值`);
            flags[name] = true;
        }
    }
    return { positionals, flags };
}
async function main() {
    const argv = process.argv.slice(2);
    if (argv.includes('--version') || argv.includes('-v')) {
        say(`${NAME} ${VERSION}`);
        return EXIT.ok;
    }
    if (argv.includes('--help') || argv.includes('-h') || argv[0] === 'help') {
        say(HELP);
        return EXIT.ok;
    }
    const args = parseArgs(argv);
    const command = args.positionals.shift() ?? 'tui';
    if (!Object.hasOwn(flagsFor, command))
        throw usageError('未知命令，运行 magpie-cli --help 查看用法。');
    for (const flag of Object.keys(args.flags)) {
        if (!flagsFor[command].split(' ').includes(flag))
            throw usageError(`${command} 不支持 --${flag}`);
    }
    if (args.flags.mcp && args.flags['no-mcp'])
        throw usageError('不能同时开启和关闭 MCP。');
    if (args.positionals.length > (['use', 'restore'].includes(command) ? 1 : 0))
        throw usageError('参数过多，运行 magpie-cli --help 查看用法。');
    const env = process.env;
    switch (command) {
        case 'tui':
            if (!process.stdin.isTTY || !process.stdout.isTTY) {
                say(HELP);
                return EXIT.usage;
            }
            return (await import('./tui.js')).runTui(env);
        case 'init':
            return runInit(env, args);
        case 'sync':
            return runSync(env, args);
        case 'status':
            return runStatus(env, args);
        case 'doctor':
            return runDoctor(env, args);
        case 'models':
            return runModels(env, args);
        case 'use':
            return runUse(env, args);
        case 'reset':
        case 'unlink':
            return runUnlink(env, args);
        case 'restore':
            return runRestore(env, args);
        case 'backups':
            return runBackups(env, args);
        default:
            return EXIT.usage;
    }
}
main()
    .then((code) => {
    process.exitCode = code;
})
    .catch((err) => {
    fail(err instanceof Error ? err.message : String(err));
    process.exitCode = err instanceof CliError ? err.exitCode : EXIT.error;
});
