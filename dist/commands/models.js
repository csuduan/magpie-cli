import { gatewayModels } from '../management.js';
import { say, usageError, EXIT } from '../ui.js';
import { loadContext } from './util.js';
import { runSync } from './sync.js';
export async function runModels(env, args) {
    const { settings } = await loadContext(env, args);
    const models = await gatewayModels(settings);
    say(`网关 ${settings.server} 提供的模型（${models.length} 个）：`);
    for (const model of models)
        say(`  ${model}`);
    return EXIT.ok;
}
export async function runUse(env, args) {
    const model = args.positionals[0]?.trim();
    if (!model)
        throw usageError('用法：magpie-cli use <模型名> --agent <id>');
    return runSync(env, args, model);
}
