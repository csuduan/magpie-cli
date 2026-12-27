# magpie-cli

管理本机 Agent 的模型接入配置，让它们直连远程 Magpie。工具不代理流量，无需常驻。**一次只设置一个 Agent**，网关共用，模型偏好和还原快照独立。

## 开始

需要 Node.js ≥ 20。从 npm 安装：`npm i -g @csuduan/magpie-cli`（命令为 `magpie-cli`）。从源码安装：`npm ci && npm i -g .`（`npm ci` 经 `prepare` 脚本自动构建）。本地安装可能使用符号链接，移动项目后请重新安装。

在交互终端运行：

```sh
magpie-cli
```

1. 首次运行时填写网关根地址（建议 HTTPS，不含 `/v1`）。验证密钥、读取远程列表后保存。已有 `MAGPIE_SERVER` / `MAGPIE_GATEWAY_KEY` 时优先使用环境变量。
2. 选择一个 Agent。默认显示已检测到的配置目录；新安装尚未创建目录时选择「显示未检测到的 Agent」。
3. 进入「模型配置」，每项操作都会先预览、确认后才写入：
   - **同步模型**：拉取网关模型列表后多选要启用的模型（默认勾选当前可见的全部模型，空格勾选）。全部勾选表示使用全部模型，以后新增的模型自动包含；只勾选子集则仅同步指定 ID。尚未设置默认模型，或原默认模型不在所选列表中时，会接着让你从中选择默认模型。Codex、Hermes 只刷新网关配置。
     - Claude Code 将勾选结果写入用户设置的顶层 `modelPicker`，替换 `/model` 内建列表。首次覆盖不同的自定义列表需额外确认。恢复接入前配置时还原原列表，原先没有则移除。
   - **设置默认模型**：在菜单中从已同步的模型中选择默认模型。Claude Code 的 Opus / Sonnet / Haiku / Small Fast 等档位键跟随默认模型，不再单独设置。
   - Codex 另有推理强度，pi 有凭据方式。接入 Claude Code 时会顺带清空 `CLAUDE_CODE_MODEL_CAPABILITIES`、`ANTHROPIC_*_MODEL_NAME` 等第三方路由残留的模型覆盖键（预览中标注「清空外来模型覆盖」，「恢复接入前配置」可还原）；`--model-only` 保持最小改动、不清空。
4. 预览里可以查看字段明细，选择「确认应用」后写入；遇到现有配置冲突需要额外确认。写入前自动备份。
5. 重启该 Agent 会话，实际验证可用后再停用本地中转，避免两个工具继续改写同一份文件。

方向键移动，Enter 确认，Esc 返回，搜索框直接输入，模型列表用空格勾选；普通菜单按 `q` 退出。非交互运行不弹出菜单。

Claude Code 需要支持 [`modelPicker`](https://code.claude.com/docs/en/settings-reference#modelpicker) 的版本。`/model` 仍可能显示 Default 和当前模型；`availableModels` 等已有策略仍然有效。本工具不修改这些策略。命令行也可启用候选列表：

```bash
magpie-cli sync --agent claude-code --model-picker all --dry-run
magpie-cli sync --agent claude-code --model-picker all
# 或指定子集（将示例替换为网关返回的 ID）
magpie-cli sync --agent claude-code --model-picker group/one,group/two
```

后续普通 `sync` 沿用候选偏好。`--model-only` 和 `--no-providers` 不刷新候选列表，也不能与 `--model-picker` 同用。

## 支持范围

| Agent ID | 主要目标 | 支持的偏好 |
| --- | --- | --- |
| `claude-code` | `~/.claude/settings.json` 的 `env` 和可选 `modelPicker` | 主模型（档位跟随默认）、`/model` 候选列表 |
| `codex` | `~/.codex/config.toml`，`model_providers.magpie` | 默认模型、推理强度；网关须支持 Responses API |
| `opencode` | `~/.config/opencode/opencode.json` 或 `.jsonc` | 默认模型、可见模型 |
| `pi` | `~/.pi/agent/models.json` 和 `settings.json` | 默认模型、可见模型 |
| `dsh` | `~/.dsh/settings.yaml` | 默认模型、可见模型，保留其余路由设置 |
| `hermes` | `~/.hermes/config.yaml` | 默认模型，模型列表不由本工具写入 |

Agent 菜单只有四项：**模型配置**（同步模型、设置默认模型）、**查看配置**、**还原配置**、**返回**。可见列表不是服务端访问控制。`gemini` 目前只支持 CLI 的 MCP 接线，不出现在模型菜单中。MCP 默认关闭；TUI 不修改 MCP、Skills、登录和权限配置。

配置目录可通过 `CLAUDE_CONFIG_DIR`、`CODEX_HOME`、`XDG_CONFIG_HOME`、`PI_CODING_AGENT_DIR`、`DSH_HOME` 和 `HERMES_HOME` 指定。`~/.magpie-cli/config.json` 支持 `agents.<id>.enabled: false` 禁用目标。切换配置路径前请先还原；快照与路径绑定。

## 还原为默认配置

进入 **Agent → 还原配置**，无需网关连接或密钥：

- **恢复接入前配置**：恢复首次接管时保存的字段值，原来不存在的字段会移除。此前使用本地 Magpie 时会恢复本地地址，须确保本地服务仍可用。
- **恢复原生模型默认配置**：移除该 Agent 由本工具托管的网关和模型覆盖项，不重置其他设置，不保证原生账户已登录。

两种操作均终止本轮模型托管。外部修改的托管字段会触发确认。首次接管快照在 `~/.magpie-cli/baselines/<id>.json`，与普通备份分离，不受备份裁剪影响。老版本没有首次快照时不能推断历史值；只允许根据已有写入记录移除匹配字段，或手动检查历史备份。没有记录时不会按 URL 删除手写配置。

`restore <id>` 是另一种操作：按清单覆盖整个文件，可能回退后来的无关修改或删除原先不存在的文件，且不回退 `state.json`。旧的多 Agent 备份可能涉及多个 Agent，使用前务必检查清单。

## 密钥与诊断

- 网关密钥优先从 `MAGPIE_GATEWAY_KEY` 读取，也可在向导中选择 macOS 钥匙串或明确保存为本地明文。后两种方式只为 CLI 提供凭据，**不能**给单独启动的 Agent 注入环境变量。
- Codex、dsh、Hermes 和采用环境变量引用的 pi 要求 CLI 与启动 Agent 的环境都能读取同一个 `MAGPIE_GATEWAY_KEY`。从 GUI 启动的进程可能不继承终端环境。
- pi 首次接入可先选 **模型配置 → 凭据方式**。如果直接选「同步模型」或「设置默认模型」，缺少匹配的环境变量时也会提示选择。选「写入配置文件」并确认应用后，网关密钥会以明文保存在 pi 的 `models.json`（权限 `0600`）。命令行 `sync` 和 `use` 可用 `--literal-key` 显式选择。后续同步沿用该方式。
- Claude Code、OpenCode 及可选 MCP 会把网关密钥写入目标配置。快照和备份也可能含有旧凭据；新写入的文件限制为 `0600`，并非加密存储。不要分享配置或备份目录。HTTP 会明文传输凭据，仅在可信网络中使用。
- 连接检查请求 `/v1/models`，不产生推理调用。能获取列表和通过文件校验不保证模型、客户端版本、协议及实际推理请求一定兼容。验证失败时停止写入；还原不依赖这项检查。

## 可选的脚本入口

```sh
magpie-cli models
magpie-cli use 'group/example' --agent pi --dry-run
magpie-cli use 'group/example' --agent pi --yes
magpie-cli sync --agent pi --yes
magpie-cli status --agent pi --json
magpie-cli doctor --agent pi
magpie-cli reset --agent pi --original --dry-run
magpie-cli reset --agent pi --yes
magpie-cli backups
magpie-cli --help
```

自 v0.5 起，写操作不再隐式批量执行。只检测到一个适用目标时可省略 `--agent`；`--agents` 兼容单个 ID。`use` 和 `sync` 共享校验、预览、确认和偏好保存；显式指定的模型优先于该 Agent 已保存的模型，旧 `config.model` 仅作为 CLI 兼容回退。`unlink` 是 `reset` 的别名，不会删除 MCP。非交互写入 Agent 需传 `--yes`，`--force` 只用于明确确认覆盖冲突。

`MAGPIE_CLI_HOME` 覆盖状态目录。`npm test` 运行隔离测试，`npm run typecheck` 类型检查，`npm run build` 生成 `dist/`。详见 [设计说明](docs/DESIGN.md)。

## License

MIT
