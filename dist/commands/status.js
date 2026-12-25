import { collectAdapters, adapterEnabled } from '../agents/adapters.js';
import { hubUrl } from '../agents/shapes.js';
import { planSync } from '../plan.js';
import { probeHub } from '../mcp.js';
import { listGatewayModels } from '../server.js';
import { inspectAgent, needsLaunchEnv, selectedModels } from '../management.js';
import { displayPath } from '../fsx.js';
import { say, EXIT, usageError } from '../ui.js';
import { loadContext, parseAgentList } from './util.js';
const labels = {
    ok: '✓ 配置一致',
    pending: '待同步',
    conflict: '有冲突',
    unmanaged: '未托管',
    undetected: '未检测到',
    disabled: '已禁用',
    error: '无法验证',
};
export async function runStatus(env, args, doctor = false) {
    const { config, settings } = await loadContext(env, args);
    const only = parseAgentList(args);
    const adapters = collectAdapters(env, config.agents).filter((a) => !only || only.includes(a.id));
    if (only?.some((id) => !adapters.some((a) => a.id === id)))
        throw usageError('未知 Agent');
    const list = await listGatewayModels(settings.server, settings.key);
    const error = list.models.length ? undefined : (list.detail ?? '没有可用模型');
    const statuses = [];
    for (const a of adapters) {
        const st = {
            id: a.id,
            label: a.label,
            detected: a.detected,
            enabled: adapterEnabled(a),
            state: 'unmanaged',
            details: [],
        };
        statuses.push(st);
        if (!st.enabled) {
            st.state = 'disabled';
            continue;
        }
        if (!a.detected) {
            st.state = 'undetected';
            continue;
        }
        const file = a.env?.file ?? a.provider?.file ?? a.mcp?.file;
        if (file)
            st.configFile = displayPath(file);
        try {
            const current = await inspectAgent(env, a);
            st.model = current.model;
            const p = current.snapshot.profile?.preferences;
            const models = selectedModels(p?.models, list.models) ?? list.models;
            const picker = selectedModels(p?.pickerModels, list.models);
            if (error || !models.length || picker?.length === 0) {
                st.state = 'error';
                st.details.push(error ?? (picker?.length === 0 ? '候选模型均已失效，请重新选择' : '可见模型均已失效'));
            }
            else if (current.managed) {
                const plan = await planSync({ env, config, settings, gatewayModels: models }, {
                    agents: [a.id],
                    includeMcp: config.sync?.mcp === true,
                    includeProviders: true,
                    model: p?.model ?? config.model,
                    modelOnly: p?.modelOnly,
                    pickerModels: picker,
                    effort: p?.effort,
                    literalKey: p?.literalKey,
                });
                st.state = plan.conflicts.length
                    ? 'conflict'
                    : plan.hasChanges
                        ? 'pending'
                        : plan.ops.length && !plan.skipped.length
                            ? 'ok'
                            : 'error';
                st.details.push(...plan.skipped.map((s) => s.reason), ...[...plan.conflicts, ...plan.ops].filter((o) => o.action !== 'keep').map((o) => o.summary));
                if (p?.model && !models.includes(p.model)) {
                    st.state = 'error';
                    st.details.push('已配置的模型不在远程列表');
                }
                if (needsLaunchEnv(a, p) && env.MAGPIE_GATEWAY_KEY?.trim() !== settings.key) {
                    st.state = 'error';
                    st.details.push('启动环境缺少匹配的 MAGPIE_GATEWAY_KEY');
                }
            }
            if (a.mcp && (args.flags.probe || (doctor && config.sync?.mcp))) {
                const hub = await probeHub(hubUrl(settings.server, a.id), settings.key);
                st.hub = {
                    ok: hub.status === 'ok',
                    detail: hub.status === 'ok' ? `hub 可用，${hub.toolCount ?? 0} 个工具` : hub.status,
                };
            }
        }
        catch {
            st.state = 'error';
            st.details.push('配置或快照不可读，请检查文件格式和权限。');
        }
    }
    if (args.flags.json)
        say(JSON.stringify({ server: settings.server, generatedAt: new Date().toISOString(), error, agents: statuses }, null, 2));
    else {
        say(`网关：${settings.server} · ${error ?? `可用模型 ${list.models.length} 个`} · 凭据来源 ${settings.keySource}`);
        for (const st of statuses) {
            say(`[${st.label}] ${labels[st.state]}${st.model ? ` · ${st.model}` : ''}`);
            for (const line of [st.configFile, ...st.details, st.hub?.detail])
                if (line)
                    say('  ' + line);
        }
    }
    if (doctor && statuses.some((st) => st.state === 'conflict'))
        return EXIT.conflict;
    return doctor &&
        (error || statuses.some((st) => st.state === 'error' || st.state === 'pending' || st.hub?.ok === false))
        ? EXIT.error
        : EXIT.ok;
}
