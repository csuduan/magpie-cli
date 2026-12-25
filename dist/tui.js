import { adapterEnabled, collectAdapters } from './agents/adapters.js';
import { loadConfig, normalizeServer, saveConfig } from './config.js';
import { credentials, saveKeychain } from './credentials.js';
import { displayPath } from './fsx.js';
import { commit, gatewayModels, inspectAgent, needsLaunchEnv, prepareReset, prepareSync, visibleModels, } from './management.js';
import { providerSpecFor } from './plan.js';
import { Terminal, ExitMenu } from './terminal.js';
import { CliError, EXIT } from './ui.js';
const item = (id, label = id) => ({ id, label });
const back = item('back', '返回');
const tiers = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fast: 'Small Fast' };
function summary(current) {
    const provider = current.active && current.active !== 'magpie' ? current.active : '';
    const state = provider || (current.local ? '本地端点' : current.managed ? '已托管' : current.url ? '自定义端点' : '未接入');
    return `${state}  ·  ${current.model || '未指定模型'}`;
}
async function setup(ui, env) {
    const { config, file } = await loadConfig(env);
    const raw = env.MAGPIE_SERVER || (await ui.input('网关设置', '网关根地址（不含 /v1，推荐 HTTPS）', config.server ?? ''));
    if (!raw)
        return;
    const server = normalizeServer(raw);
    let key = env.MAGPIE_GATEWAY_KEY?.trim();
    let storage = 'env';
    if (!key) {
        const choice = await ui.choose('凭据来源', [
            item('env', '使用环境变量（推荐）'),
            ...(process.platform === 'darwin' ? [item('keychain', 'macOS 钥匙串（CLI 专用）')] : []),
            item('file', '本地明文（权限 0600，CLI 专用）'),
        ], [server, 'Codex、dsh 和 Hermes 启动时需要 MAGPIE_GATEWAY_KEY。pi 可选明文写入 models.json。']);
        if (!choice)
            return;
        if (choice === 'env')
            return ui.message('使用环境变量', ['请在启动 CLI 和 Agent 的环境中设置 MAGPIE_GATEWAY_KEY，然后重新启动。']);
        storage = choice;
        key = await ui.input('网关设置', '请输入密钥（不会回显）', '', true);
        if (!key)
            return;
    }
    const ok = await ui.choose('网关设置', [back, item('save', '验证连接并保存')], [
        server,
        ...(env.MAGPIE_SERVER ? ['地址由 MAGPIE_SERVER 指定。'] : []),
        `使用${storage === 'env' ? '环境变量' : storage === 'file' ? '本地配置文件（明文）' : '钥匙串'}，将向此地址发送凭据。`,
        ...(server.startsWith('http:') ? ['注意：HTTP 传输未加密。'] : []),
        '仅保存网关；不会改动任何 Agent。',
    ]);
    if (ok !== 'save')
        return;
    ui.busy('验证网关');
    const list = await gatewayModels({ server, key, serverSource: 'config', keySource: 'flag' });
    if (storage === 'keychain')
        saveKeychain(server, key);
    await saveConfig({
        ...config,
        server,
        key: storage === 'file' ? key : undefined,
        keychain: storage === 'keychain' || undefined,
    }, file);
    await ui.message('网关已保存', [`鉴权成功，可用模型 ${list.length} 个。选择一个 Agent 继续。`]);
}
async function preview(ui, env, config, a, title, details, build) {
    ui.busy('生成变更预览');
    let plan = await build(false);
    if (plan.conflicts.length) {
        const warnings = plan.conflicts.flatMap((op) => [
            op.summary,
            ...op.changes.filter((c) => !c.includes('--force')),
        ]);
        await ui.message('已有配置冲突 · 尚未写入', warnings);
        if ((await ui.choose('处理冲突', [back, item('continue', '允许覆盖冲突字段，继续预览')], [a.label, '其他 Agent 不受影响。'])) !== 'continue')
            return;
        const original = plan;
        plan = await build(true);
        if (plan.conflicts.length ||
            original.conflicts.some((c) => !plan.ops.some((o) => o.file === c.file && o.prevContent === c.prevContent))) {
            throw new CliError('冲突尚未解决或文件已变化，请重新检查。');
        }
    }
    if (!plan.hasChanges)
        return ui.message(a.label, ['配置已经一致，无需写入。']);
    const ops = plan.ops.filter((op) => op.action !== 'keep');
    const lines = [...details, ...ops.map((op) => op.summary), '仅修改当前 Agent；自动保存备份。'];
    for (;;) {
        const answer = await ui.choose(`${a.label} / ${title}`, [back, item('diff', '查看字段明细'), item('write', '确认应用')], lines);
        if (answer === 'diff') {
            await ui.message('字段明细 · 敏感值已隐藏', ops.flatMap((op) => [op.summary, ...op.changes]));
            continue;
        }
        if (answer !== 'write')
            return;
        ui.busy('备份、写入并校验');
        const result = await commit(env, config, plan, `${a.id} ${title}`);
        await ui.message('已完成', [
            `${a.label} · ${title}`,
            `备份：${result.backupId}`,
            '请重启该 Agent 会话。文件校验不代表推理请求已经验证。',
        ]);
        return;
    }
}
async function reset(ui, env, config, a, current) {
    const mode = await ui.choose(`${a.label} / 还原为默认配置`, [
        ...(current.snapshot.profile ? [item('original', '恢复接入前配置（推荐）')] : []),
        item('default', '恢复原生模型默认配置'),
        back,
    ], ['仅还原托管的模型和网关字段，不删除登录、MCP、权限、主题等。', '恢复原生默认配置后可能需要重新登录。']);
    if (mode !== 'original' && mode !== 'default')
        return;
    await preview(ui, env, config, a, mode === 'original' ? '恢复接入前配置' : '移除模型覆盖', [], (force) => prepareReset(env, config, a, mode, force));
}
function keyNote(a, p) {
    return a.env || a.id === 'opencode'
        ? '注意：该配置将以明文保存密钥（文件权限 0600）。'
        : a.id === 'pi' && p.literalKey
            ? '注意：密钥将明文写入 models.json（文件权限 0600）。'
            : '凭据：Agent 启动环境中的 MAGPIE_GATEWAY_KEY。';
}
async function choosePiCredentials(ui, hasKey, firstSetup) {
    return ui.choose('pi / 凭据方式', [
        hasKey ? item('env', '环境变量引用（推荐）') : back,
        item('file', '写入配置文件（明文，权限 0600）'),
    ], [
        ...(hasKey ? [] : ['当前环境缺少匹配的 MAGPIE_GATEWAY_KEY。', '如需引用环境变量，请设置后重启 CLI 和 pi。']),
        '选择写入时，pi 会从 models.json 读取网关密钥。',
        ...(firstSetup ? ['接下来选择模型，确认应用后才会保存。'] : []),
    ]);
}
/** 就地提示可恢复的错误，让用户留在当前菜单；退出菜单与配置文件损坏仍交给外层。 */
async function failure(ui, err) {
    if (err instanceof ExitMenu || (err instanceof CliError && err.message.startsWith('配置文件')))
        return false;
    await ui.message('操作未完成', [err instanceof CliError ? err.message : '请检查配置文件格式、路径与权限。']);
    return true;
}
/**
 * 模型配置：每项操作先预览，确认后才写入。
 * 「同步模型」拉取网关列表并多选要启用的模型，随后保证有可用的默认模型。
 */
async function modelSettings(ui, env, config, a, current) {
    const settings = credentials(env, config);
    // 只有 provider 条目内嵌模型列表的 Agent（opencode / pi / dsh 及同形状的自定义 Agent）需要多选。
    const selectable = providerSpecFor(a)?.needsModels === true;
    for (;;) {
        const prefs = structuredClone(current.snapshot.profile?.preferences ?? {});
        delete prefs.modelOnly; // 菜单明确展示并管理所有档位。
        const choices = [
            item('sync', `同步模型    ${selectable ? (prefs.models ? `已选 ${prefs.models.length} 个` : '全部') : '刷新网关配置'}`),
            item('model', `设置默认模型    ${prefs.model || '未设置'}`),
        ];
        if (a.id === 'claude-code')
            for (const [id, label] of Object.entries(tiers))
                choices.push(item(id, `${label} 档位    ${prefs.tiers?.[id] ?? '跟随默认'}`));
        if (a.id === 'codex')
            choices.push(item('effort', `推理强度    ${prefs.effort ?? '保持现状'}`));
        if (a.id === 'pi')
            choices.push(item('cred', `凭据方式    ${prefs.literalKey ? '写入配置文件（明文）' : '环境变量引用'}`));
        const choice = await ui.choose(`${a.label} / 模型配置`, [...choices, back], [
            settings.server,
            ...(selectable ? [] : ['该 Agent 不写入模型列表；「同步模型」只刷新网关配置。']),
            ...(current.managed ? [] : ['尚未接入：选择模型后写入网关配置。']),
            '每项操作先预览，确认后才写入。',
        ]);
        if (!choice || choice === 'back')
            return;
        const p = structuredClone(prefs);
        const hasKey = env.MAGPIE_GATEWAY_KEY?.trim() === settings.key;
        const apply = async (title, details) => {
            if (a.id === 'pi' && needsLaunchEnv(a, p) && !hasKey) {
                if ((await choosePiCredentials(ui, hasKey, false)) !== 'file')
                    return;
                p.literalKey = true;
            }
            return preview(ui, env, config, a, title, [
                `网关 → ${settings.server}`,
                ...details,
                keyNote(a, p),
                ...(current.local ? ['注意：当前配置仍指向本地端点。'] : []),
            ], (force) => prepareSync(env, config, settings, a, current.snapshot, p, { force }));
        };
        try {
            if (choice === 'cred') {
                const selected = await choosePiCredentials(ui, hasKey, !p.model);
                if (!selected || selected === 'back')
                    continue;
                if (selected === 'env')
                    delete p.literalKey;
                else
                    p.literalKey = true;
                if (p.model) {
                    await apply('凭据方式', []);
                    current = await inspectAgent(env, a);
                    continue;
                }
                // 首次接入时沿用同步流程，凭据与模型在同一次预览中确认。
            }
            if (choice === 'sync' || choice === 'cred') {
                ui.busy('读取远程模型');
                const models = await gatewayModels(settings);
                if (selectable) {
                    // 默认勾选当前可见的模型；全选 = 使用全部模型（自动包含以后新增的模型）。
                    const checked = new Set(visibleModels(p, models));
                    const done = await ui.choose(`${a.label} / 选择要启用的模型`, models.map((m) => item(m)), ['空格勾选，Enter 完成。全部勾选 = 自动包含以后新增的模型。'], { search: true, checked });
                    if (!done)
                        continue;
                    if (!checked.size) {
                        await ui.message('未更新', ['至少勾选一个模型。']);
                        continue;
                    }
                    if (checked.size < models.length)
                        p.models = models.filter((m) => checked.has(m));
                    else
                        delete p.models;
                }
                const visible = visibleModels(p, models);
                if (!visible.includes(p.model ?? '')) {
                    const model = await ui.choose(`${a.label} / 选择默认模型`, visible.map((m) => item(m)), [p.model ? `原默认模型 ${p.model} 不在所选列表中，请重新选择。` : '请选择默认模型。'], { search: true });
                    if (model === undefined)
                        continue;
                    p.model = model;
                }
                await apply('同步模型', [
                    `模型列表：${selectable ? (p.models ? p.models.join(', ') : `全部 ${models.length} 个（自动包含新增）`) : '不写入该 Agent 的配置'}`,
                    `默认模型：${prefs.model && prefs.model !== p.model ? `${prefs.model} → ` : ''}${p.model}`,
                ]);
                current = await inspectAgent(env, a);
                continue;
            }
            if (choice === 'model') {
                ui.busy('读取远程模型');
                const models = await gatewayModels(settings);
                const visible = visibleModels(p, models);
                if (!visible.length) {
                    await ui.message('没有可选模型', ['已同步的模型均已不可用，请先用「同步模型」重新选择。']);
                    continue;
                }
                const model = await ui.choose(`${a.label} / 选择默认模型`, visible.map((m) => item(m)), p.models ? ['只能从已同步的模型中选择；更换列表请用「同步模型」。'] : [], { search: true, initial: p.model });
                if (model === undefined)
                    continue;
                p.model = model;
                await apply('设置默认模型', [`模型：${current.model || '未设置'} → ${p.model}`]);
                current = await inspectAgent(env, a);
                continue;
            }
            // 档位和推理强度随默认模型一起写入。
            if (!prefs.model) {
                await ui.message('请先设置默认模型', ['在「设置默认模型」中选择后，才能配置该项。']);
                continue;
            }
            if (choice === 'effort') {
                const selected = await ui.choose('推理强度', ['low', 'medium', 'high'].map((m) => item(m)), ['可用强度取决于模型和网关。'], {
                    initial: p.effort,
                });
                if (selected === undefined)
                    continue;
                p.effort = selected;
                await apply('推理强度', [`推理强度：${prefs.effort ?? '保持现状'} → ${p.effort}`]);
                current = await inspectAgent(env, a);
            }
            if (Object.hasOwn(tiers, choice)) {
                const id = choice;
                ui.busy('读取远程模型');
                const models = await gatewayModels(settings);
                const selected = await ui.choose(tiers[id], [item('', '跟随默认模型'), ...models.map((m) => item(m))], [], {
                    search: true,
                    initial: p.tiers?.[id],
                });
                if (selected === undefined)
                    continue;
                p.tiers ??= {};
                if (selected)
                    p.tiers[id] = selected;
                else
                    delete p.tiers[id];
                await apply(`${tiers[id]} 档位`, [`${tiers[id]}：${prefs.tiers?.[id] ?? '跟随默认'} → ${selected || '跟随默认'}`]);
                current = await inspectAgent(env, a);
            }
        }
        catch (err) {
            if (!(await failure(ui, err)))
                throw err;
        }
    }
}
async function agentMenu(ui, env, config, a) {
    const paths = Array.from(new Set([a.env?.file, a.provider?.file, a.provider?.model?.file].filter((f) => !!f))).map(displayPath);
    for (;;) {
        const current = await inspectAgent(env, a);
        const action = await ui.choose(a.label, [item('models', '模型配置'), item('info', '查看配置'), item('reset', '还原配置'), back], [summary(current), ...paths]);
        if (!action || action === 'back')
            return;
        try {
            if (action === 'info') {
                const prefs = current.snapshot.profile?.preferences;
                await ui.message(a.label, [
                    ...paths,
                    summary(current),
                    `端点：${current.url?.split(/[?#]/)[0].replace(/\/\/.*@/, '//***@') || '未指定'}`,
                    `接入前快照：${prefs ? '有' : '无'}`,
                    ...(prefs ? JSON.stringify(prefs, null, 2).split('\n') : []),
                ]);
            }
            else if (action === 'reset')
                await reset(ui, env, config, a, current);
            else
                await modelSettings(ui, env, config, a, current);
        }
        catch (err) {
            if (!(await failure(ui, err)))
                throw err;
        }
    }
}
export async function runTui(env, ui = new Terminal()) {
    let showAll = false;
    let first = true;
    let initial;
    ui.start();
    try {
        for (;;) {
            try {
                const { config } = await loadConfig(env);
                const server = env.MAGPIE_SERVER || config.server;
                if ((!server || !(env.MAGPIE_GATEWAY_KEY || config.key || config.keychain)) && first) {
                    first = false;
                    await setup(ui, env);
                    continue;
                }
                const adapters = collectAdapters(env, config.agents).filter((a) => adapterEnabled(a) &&
                    (a.detected || showAll) &&
                    (a.env || a.provider) &&
                    (a.id === 'claude-code' || a.provider?.model || a.id === 'opencode'));
                const choices = [];
                for (const a of adapters) {
                    let label = '未检测到 · 接入将创建配置';
                    if (a.detected) {
                        try {
                            label = summary(await inspectAgent(env, a));
                        }
                        catch {
                            label = '配置异常';
                        }
                    }
                    choices.push(item(a.id, `${a.label}    ${label}`));
                }
                choices.push(item('gateway', '网关与凭据设置'), item('toggle', showAll ? '隐藏未检测到的 Agent' : '显示未检测到的 Agent'), item('quit', '退出'));
                const selected = await ui.choose('Agent 管理', choices, [`网关：${server || '未设置（仍可离线还原）'}`, '每次只管理一个 Agent'], { initial });
                if (!selected || selected === 'quit')
                    break;
                initial = selected;
                if (selected === 'gateway')
                    await setup(ui, env);
                else if (selected === 'toggle')
                    showAll = !showAll;
                else
                    await agentMenu(ui, env, config, adapters.find((a) => a.id === selected));
            }
            catch (err) {
                if (err instanceof ExitMenu)
                    break;
                await ui.message('操作未完成', [
                    err instanceof CliError ? err.message : '请检查配置文件格式、路径与权限。',
                ]);
                if (err instanceof CliError && err.message.startsWith('配置文件'))
                    break;
            }
        }
    }
    catch (err) {
        if (!(err instanceof ExitMenu))
            throw err;
    }
    finally {
        ui.stop();
    }
    return EXIT.ok;
}
