# magpie-cli 设计文档

> v0.5.0 · 目标：把本机 coding agent 的 provider/路由安全地接上服务端 magpie
> 网关（MCP hub 接线作为可选项保留）；全程预览、备份、可回滚。
> v0.4.0 起内置 agent 扩到 claude-code / opencode / codex / pi / dsh / hermes。

## 1. 目标与非目标

**目标**

- 交互终端无参数运行进入向导，配置一次网关，逐个选择 Agent，禁止隐式批量改写；
- 每个 agent 只维护一条名为 `magpie` 的 MCP 条目，工具分配完全交给服务端
  Library 管理（本地零工具清单，服务端勾选即时生效）；
- 对用户配置文件的改动是**可审计、可回滚**的：预览 → 备份 → 原子写 → 校验 →
  失败回滚 → 记账（state.json）。

**非目标（v1 不做）**

- 不重做 magpie 自带的密封包同步（WebDAV/S3/GitHub，AES-256-GCM）——那是
  magpie `sync` 的领地，本 CLI 只做 agent 配置接线；
- 不管理服务端 Library 的 per-agent server 勾选（有 Web/TUI 就够了）；
- 不做常驻进程/文件监听；同步是显式的（想自动就挂 cron）。

## 2. 架构分层

```
cli.ts ── tui.ts + terminal.ts（独立配置菜单 / 模型搜索 / 迁移 / 离线还原）
       └─ 命令层 commands/*（init/sync/status/doctor/models+use/unlink/restore/backups）
              │
              ├── management.ts 单目标约束、偏好、字段快照、还原、提交锁
              ├── credentials.ts 凭据解析、macOS 钥匙串（凭据不进命令行参数）
              ├── plan.ts   规划：现状 vs 期望 → PlanOp[]（只读，无副作用）
              ├── apply.ts  应用：备份 → 原子写 → 校验 → 回滚 → 记账
              │
              ├── agents/   适配器（claude-code/opencode/codex/gemini/pi/dsh/hermes + 自定义）
              │     shapes.ts   条目形状与 hub URL
              │     envkeys.ts  Claude 模型网关 env 键
              │     providers.ts 各 agent 的 provider 表与路由键形状
              │
              ├── jsonc.ts  JSONC 最小编辑器（jsonc-parser AST + 手写字节级编辑）
              ├── toml.ts   TOML 行级托管表编辑器（smol-toml 校验）
              ├── yaml.ts   YAML 字节级编辑器（yaml AST + 保守序列化）
              │
              ├── mcp.ts    MCP Streamable HTTP 客户端（探测用）
              ├── server.ts 网关 /v1/models
              │
              ├── backup.ts 备份（blob + manifest，恢复含"删除当时新建的文件"）
              ├── state.ts  记账（写入过什么、值哈希、备份 id）
              └── config.ts 配置与 server/key 解析（flag > env > config.json）
```

依赖仅三个运行时包：`jsonc-parser`（只取 AST）、`smol-toml`（只做全文校验）、
`yaml`（只取 AST）。

## 3. 数据模型

**config.json**（`~/.magpie-cli/config.json`，可被 `MAGPIE_CLI_HOME` 挪走）

```json
{
  "server": "https://gateway.example",
  "key": "仅 --save-key 时写入",
  "backup": { "keep": 30 },
  "sync":  { "mcp": false, "providers": true },
  "agents": { "<id>": { "enabled": false, "file": "...", "format": "jsonc", "path": ["mcpServers", "magpie"], "shape": "claude" } }
}
```

**baselines/<id>.json**：首次接管时，按文件、格式、路径、键名保存原始字段及最后一次目标值的哈希；字段原来不存在和显式 null 分开处理。偏好包含该 Agent 的默认模型、可见列表、档位或推理强度。后续切换不重写原始值。还原在最新文件上仅重新编辑受管字段，外部漂移要求确认，成功后写入 null 结束本轮托管。还原计划与普通同步共用备份和写入事务，不发起网关请求。普通备份包含快照变更前的版本，因此需保护整个状态目录。

**state.json**：`entries[key] = { file, path, hash, updatedAt, backupId }`，
key 形如 `claude-code:mcp`、`claude-code:env:ANTHROPIC_MODEL`。`hash` 是写入值的
canonical hash（键排序稳定序列化），用于把"文件里的现值"判定为"我们写的"。

**backups/<id>/**：`id = 20261211T101530.123Z-ab12`；`files/<i>` 存原文件字节与
权限；`manifest.json` 最后写（存在即完整）。恢复语义：当时存在的文件字节级还原，
当时不存在的文件删除。

## 4. 规划与所有权判定

每个目标 op 带 `mode`：

- `value`——整个值写在 `path` 上（JSONC，OpenCode 的默认模型标量）；
- `table`——把一组键合并进 `path` 指向的映射（TOML/YAML 的 provider 表、
  OpenCode 的 provider、codex/pi/dsh/hermes 的 provider 与路由键）。merge 语义：只动列出的键，
  同段其余键（如 dsh 的 `reasoningEffort`）原样保留。

判定规则（value 对整个值、table 对列出的键逐键）：

```
现值 == 期望           → keep
现值缺失               → create-entry / create-file（连文件一起建）
现值 != 期望：
  state.hash == 现值    → update-entry（我们写的，如密钥轮换）
  现值 URL 指向同一网关 → update-entry（多半是 magpie 桌面版写的，覆盖）
  其余                  → conflict（外来条目；--force 或 unlink 后 sync）
```

env 键逐键判定后合并成一个 op：任一键外来冲突则整个 op 冲突。
`use <model>` 复用同一规划引擎。provider 目标按 agent 声明（`providerSpecFor`），
路由键是 provider 目标上的可选 `model` 子目标；pi 的路由键在另一个文件
（settings.json），跨文件不做链式编辑。opencode/pi/dsh 的 provider 表需要远程
模型列表（`needsModels`），拿不到 `/v1/models` 就整个跳过；hermes 不需要，
没有模型列表也能写 provider。codex 的模型路由键在 TOML 根表，用同一套 table
模式规划（写入位置在表头之前）。
交互入口与命令入口共用 `prepareSync`，都在调用底层规划器之前验证网关和目标模型；即使某个适配器构建配置本身不需要列表，鉴权失败也不会继续。`reset` / `unlink` 通过 `prepareReset` 仅处理模型配置；没有快照的旧版配置使用写入记录匹配，不依据同网关 URL 猜测删除权限。

冲突以 exit code 3 呈现，`--dry-run` 也一样（CI 可用来探测漂移）。

## 5. 应用事务（apply.ts）

1. 预检：计划到执行之间文件未变（内容不等即拒绝，防并发踩踏）；
2. `createBackup`（文件存在 → 存字节+权限；不存在 → 记 existed:false）；
3. 将同文件的 provider、模型、MCP 操作按顺序合并，每个文件只提交一次：临时文件 + fsync + rename 原子写（目标若是符号链接，解析到真实路径再写）；
4. 所有文件提交后校验最终文本和每个操作：重新解析文件，逐键与期望 canonical 比对；
5. 任一步失败 → `restoreBackup` 恢复本次备份涉及的全部文件，exit 3；
6. 全部成功 → `recordApplied` 写 state.json（删除类 op 清记账），最后按 keep 裁剪备份。

state 写入走 `mkdir` 独占目录锁（30s 失窃判定），避免两台进程并发记账。

## 6. JSONC 最小编辑器（jsonc.ts）

不用 `jsonc-parser` 的 `modify`：其 `withFormatting` 以 `keepLines:false` 重排
编辑区整段，会把紧凑的兄弟属性展开。自研方案：

- `parseTree`/`findNodeAtLocation` 只用来定位节点（字节区间）；
- **覆盖**：替换值节点的字节区间，缩进取该行行首缩进，长值转块级展开；
- **插入**：锚点对象最后一个属性后追加；锚点是单行对象则内联 `, "k": v`，
  多行对象则换行缩进追加；空 `{}` 整体替换花括号；缺失的中间层包装成嵌套
  对象一次写入（`remainder = wrapped[key]`）；
- **删除**：沿用 jsonc-parser 的逗号归属规则（删 i>0 连前逗号；i==0 连后逗号
  并补回下一行行首；唯一属性清空花括号），保证删后仍是合法 JSON；
- 编辑后全文重解析校验；CRLF 文件的插入内容也用 CRLF；缩进单位从文档探测
  （tab / 最小空格宽），缺省 2 空格；空文件直接生成 2 空格缩进 JSON。

## 7. TOML 托管表编辑器（toml.ts）

行级扫描表头（支持 `[[array]]`、引号键、行尾注释），目标表范围 = 表头到下一个
任意表头。键行原位替换（保留缩进与行尾注释），新键插在表内键块末尾；整表
不存在时追加到文件末尾，若存在更深的 `[a.b.c]` 隐式父表则插到它前面（TOML
允许 super-table 后置定义，前置更稳）。每次编辑后用 smol-toml 全文重解析校验。

## 8. YAML 字节级编辑器（yaml.ts）

与 JSONC/TOML 同思路：`yaml` 包只用来取 AST 与字节区间，改动是手写字节拼接，
不做全文重序列化（否则注释、键顺序、格式全丢）。要点：

- **定位**：沿 `path` 逐层走 AST（`walkTo`）；flow 写法、别名/merge key、
  重复键、非映射中间层一律报 `YamlEditError` 拒编（不猜）；多文档文件拒绝；
- **改值**：替换 value 节点的字节区间。`key:`（空值）的区间是零长、落在
  换行处；`key: # 注释` 同理——插入时保住行尾注释；块级集合的替换从行首
  开始（集合的 range 含换行，先回退一行），整个块自带缩进重写；
- **插入**：新键锚定在最后一个键值对之后（跳过行尾注释），缩进对齐兄弟键；
  值的序列化走保守规则：仅 `[A-Za-z][A-Za-z0-9_./-]*` 且不撞 YAML 1.1
  布尔词（yes/no/on/off/true/false/null/~/.inf/.nan…）才裸写，否则
  JSON 风格双引号；
- **删除**：整行跨度摘除；表删空后向上剪掉空祖先（含根层键）；
- **安全网**：每次编辑后全文重解析 + 期望模型语义比对（mergeInto 后
  canonical 相等才算成功），失败即抛错——宁可不写也不写坏；
- CRLF 文件的插入内容同样用 CRLF；空文件/纯注释文件直接生成或追加。

## 9. MCP 探测（mcp.ts）

Streamable HTTP 握手：`POST initialize`（Accept: `application/json,
text/event-stream`）→ 记录 `mcp-session-id` → `notifications/initialized`（202）
→ 分页 `tools/list`。响应兼容 JSON 与 SSE（`data:` 行）。错误分类：
401/403 → unauthorized（密钥无效）；404 → router-off（服务端 Router 未开）；
5xx → server-error；连接失败 → unreachable；JSON-RPC error → protocol-error。
hub 的 `instructions` 里会带服务端未授权工具的提示行，`extractWithheldTools`
把它们摘出来（提示去服务端 Library 勾选）。

## 10. 测试

`node:test`，覆盖：

- 编辑器：紧凑 JSON 兄弟保留、注释保留、CRLF、幂等、删除的逗号正确性、类型冲突、损坏文件拒编；
  TOML 表头/引号键/行尾注释；YAML merge 语义、null 值键下创建、空/纯注释文件、
  行尾注释保留、布尔词加引号、逐键删除与空祖先剪枝、flow/别名/重复键/多文档拒编、
  CRLF、插入顺序；
- 规划/应用：新建/更新/keep/冲突/force、密钥轮换、env 键、校验失败整体回滚、
  计划后外部改动拒绝、unlink 所有权、备份裁剪与恢复（含删除新建文件）；
  pi（跨文件路由键不链式）、dsh（外来路由键冲突 → force、reasoningEffort 保留）、
  hermes（无模型列表也能写 provider、注释保留、unlink 剪枝）、无远程列表时
  pi/dsh 跳过而 hermes 不跳过；
- MCP：假网关（JSON + SSE + 分页 + 401/404/拒连）；
- CLI 端到端：子进程 + 临时 HOME/MAGPIE_CLI_HOME + 假 magpie 网关，走完
  init → sync → status --probe → models → use → doctor → unlink → restore
  全链路（六个目标逐个配置）；非交互缺 `--yes` 拒写；缺密钥给指引。

- 单 Agent 回归：拒绝批量和未知参数、离线还原、快照裁剪、手改冲突、作用域、路径迁移、同文件组合写入、鉴权失败、独立偏好、档位和列表。

## 11. 已知取舍

- `~/.claude.json` 是严格 JSON，但用 JSONC 编辑器处理（JSON ⊂ JSONC），
  兼容 `CLAUDE_CONFIG_DIR` 迁移后的 `.claude.json`；
- 自定义 agent 的 TOML 表只支持一层内联表/扁平原语数组（magpie 场景够用，
  更深结构直接报错而不是猜）；YAML 编辑器同样偏保守：flow/别名/merge key/
  重复键/多文档拒编，锚点与注释附近的复杂结构宁可拒绝；
- pi/dsh/hermes 暂只做 provider/路由，MCP hub 接线后续版本考虑；
- state.json 损坏时静默按空状态处理（最坏情况是下次 sync 判为"同网关覆盖"）；
- 环境变量与 config.json 都未设置时的报错给出三种补救路径（init / export / --key）。
