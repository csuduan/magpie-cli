import { cliHome, loadConfig, normalizeServer, saveConfig, describeEnvSources } from '../config.js';
import { collectAdapters } from '../agents/adapters.js';
import { displayPath, fileExists } from '../fsx.js';
import { maskSecret, say, usageError, EXIT } from '../ui.js';
import { flagValue } from './util.js';
/** `magpie-cli init`：写入/更新 ~/.magpie-cli/config.json，不做任何 agent 改写。 */
export async function runInit(env, args) {
    const serverRaw = flagValue(args, 'server');
    if (serverRaw === undefined) {
        throw usageError('用法：magpie-cli init --server <网关地址> [--key <网关密钥> --save-key] [--model <默认模型>]');
    }
    const server = normalizeServer(serverRaw);
    const key = flagValue(args, 'key');
    const saveKey = args.flags['save-key'] === true;
    const model = flagValue(args, 'model');
    if (key !== undefined && !saveKey) {
        say('提示：未加 --save-key，密钥不会写入配置文件；请改用 MAGPIE_GATEWAY_KEY 环境变量。');
    }
    const { config, file, existed } = await loadConfig(env);
    if (config.server !== server) {
        delete config.key;
        delete config.keychain;
    }
    config.server = server;
    if (key !== undefined && saveKey) {
        config.key = key;
        delete config.keychain;
    }
    if (model !== undefined && model.trim() !== '')
        config.model = model.trim();
    await saveConfig(config, file);
    say(`✓ ${existed ? '已更新' : '已写入'} ${displayPath(file)}`);
    say(`  server: ${server}`);
    if (config.key !== undefined)
        say(`  key:    ${maskSecret(config.key)}（来自配置文件）`);
    if (config.model !== undefined)
        say(`  model:  ${config.model}（仅用于未设置独立偏好的 sync）`);
    say('');
    say('环境变量：');
    for (const line of describeEnvSources(env))
        say(`  ${line}`);
    say('');
    say('检测到的 agent：');
    const adapters = collectAdapters(env, config.agents);
    for (const a of adapters) {
        const target = a.env ?? a.provider ?? a.mcp;
        const hasConfig = target !== undefined && fileExists(target.file);
        say(`  ${a.detected ? '•' : '○'} ${a.label.padEnd(12)} ${a.id}${a.detected ? '' : '（未检测到）'}${hasConfig ? '' : '（将新建配置）'}`);
    }
    say('');
    say('下一步：运行 magpie-cli 选择一个 Agent，或用 magpie-cli sync --agent pi --dry-run 预览。');
    say('Codex、dsh 和 Hermes 启动时需要 MAGPIE_GATEWAY_KEY。pi 默认也需要，可选明文写入 models.json。');
    say(`配置目录：${displayPath(cliHome(env))}`);
    return EXIT.ok;
}
