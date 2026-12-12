# 编码代理迁移基线

这组数据固定迁移前 opi 的行为。JSONL 均为手写样本，每行一个 JSON 对象。`read-tool.json` 是 GUI 首个真实 `read` 工具的 HTTP 声明。`requests.ts` 只组装预期 HTTP 请求，不导入任何包。不要用迁移后的实现重新生成预期。现有集成测试通过旧宿主**执行被测操作**。替换宿主时保留同一批输入和断言，不并行运行两个宿主来计算差异。

## 源码来源

- opi 基准提交：`874395b7a15baafc9734050a9958b03f0bb52d83`。本机安装的 `@earendil-works/pi-coding-agent` 为 `1.9.1`。同一安装中的 `pi-agent-core`、`pi-ai`、`pi-schema`、`pi-tui`、`pi-mcp`、间接依赖 `pi-codemode` 均为 `1.9.1`。`package.json` 固定六个直接 Pi 依赖，不依赖被忽略的本机 `bun.lock` 固定版本。
- [npm 发布证明](https://registry.npmjs.org/-/npm/v1/attestations/@earendil-works%2fpi-coding-agent@1.9.1) 指向 `refs/tags/v1.9.1`，其中 `resolvedDependencies[0].digest.gitCommit` 与检出的提交均为 `85d8aa1104042064da11f68c1f77cbd931dbb769`。发布 tarball 的实测 SHA-512 为 `200cc7b3e81346ba395bcbd82977a23f6317e9781f8dc4dd4cefdb7e5410451765633e63ddc407012d70a499ded7f90108ec93c6718cc6a9a4e43a501d99262f`。
- [上游源码与测试](https://github.com/earendil-works/pi/tree/85d8aa1104042064da11f68c1f77cbd931dbb769/packages/coding-agent)。下表中的上游路径相对 `packages/coding-agent/src/`。阶段 1 未移入上游实现。阶段 2 的来源和验证见下文。

## 样本怎么读

| 样本 / 选定叶节点 | GUI 当前分支里的正文来源 | 恢复后的模型上下文 |
| --- | --- | --- |
| `new.jsonl` / `null` | 无，列表标题 `(no messages)` | 无模型消息，首条追加的 `parentId` 是 `null` |
| `tree.jsonl` / `pruned` | `system, question, call, result` | `patch/high`，可用 `codemode`。保留 `RAW_QUESTION`，不含 `code` 调用和 `SCRIPT_OUTPUT` 结果 |
| 同上 / `edited` | 同上，仍显示 `RAW_QUESTION` | 同一工具和模型。只有问题正文替换为 `EDITED_QUESTION`，调用仍被裁剪 |
| 同上 / `restored` | 同上，结果中可展开 `code/1` 的写入差异 | 恢复配对的 `code` 调用与结果，保留编辑后的问题。不发送嵌套 diff |
| 同上 / `notice` | `system, question, other-system, kept, notice` | 兄弟分支使用 `flat/off`，工具集合明确为空。系统新增 `SYSTEM_BETA`，`CUSTOM_NOTICE` 进入上下文。没有 `call/result` 或编辑后的问题 |
| 同上 / `summary`（文件末尾） | `summary, kept, notice`。`summary` 同时提供系统快照和摘要 | `flat/off`，无工具。从快照、`EARLIER_WORK`、`KEPT_QUESTION`、`CUSTOM_NOTICE` 继续，不含 `RAW_QUESTION` 或另一分支工具结果 |
| `legacy-v1.jsonl` / 唯一用户消息 | `V1_QUESTION`，原文件没有版本号和条目 ID | 同一条用户消息，不要求迁移前随机分配的 ID 相同 |
| `legacy-v2.jsonl` / `hook` | `question, hook` | `V2_QUESTION` 和自定义消息 `V2_NOTICE`，不是两条 user 消息 |

`tree.jsonl` 在列表里只有一个 `Baseline branches`。列表不选择叶节点。GUI 全树能定位 `question` 的原文和 `result` 的嵌套 diff，即使当前模型上下文没有这两项。`migration-baseline.test.ts` 分别检查目录、GUI、分支模型投影及原地追加后的文件前缀。`system-prompt-session.test.ts` 对 `edited/restored/summary` 分别从临时副本发出下一轮请求，核对实际消息和调用 ID，而非仅验证内存回放。

**早期格式的限制：** 原仓库的无版本头样本主要用于 `catalog/session-{index,search}.test.ts` 扫描，不是旧格式续聊凭据。新增 v1/v2 是合成样本，不来自用户会话。已在副本确认，上游 `SessionManager._loadEntries` 打开旧文件时会调用 `_rewriteFile()`：v1 补树 ID，v2 将 `hookMessage` 改为 `custom`，两者都改写文件头为 v3。记录这一差异，但不要求新宿主复现改写。上述两例只验证读取，不证明任意 v1/v2 文件可不改原前缀而续写。阶段 2 不应原样移植这个读时副作用。

## 真实请求

`tests/cli/model-server.ts` 在回环地址接收 OpenAI Completions 请求。临时 `models.json` 定义 `fixture/patch` 和 `fixture/flat`，不用真实凭据。每种模型比较五个完整 HTTP body：首轮 `probe now` → `probe` 回调 → `unchanged` → `changed` → 释放后重开同一文件的 `resumed`。`probe` 有一个必填字符串参数。服务返回固定调用 ID `call-1`，结果必须引用这个 ID。

- 首轮系统文本只含 `PROJECT_ALPHA` 和所选 `probe` 规则。未变化的下一轮不重复追加指令。
- `changed` 同时改项目指令和工具。`patch` 保留前缀，在对应位置增加工具与段落更新。`flat` 把更新折回首条系统消息和顶层工具数组。
- 固定本地日期与缓存设置。将临时工作区、平台和该会话的 ID 作为预期参数，不忽略 `prompt_cache_key`。声明顺序、完整参数 schema、消息顺序、工具参数与结果一并比较。重开后不手动重新设置模型或启用工具。

## 按用户行为迁移

各阶段容易遗漏的输入、时序和异常路径见[宿主补充验收清单](host-acceptance.md)。清单区分当前实测、可复用的 opi 断言和待取证的上游行为。

“移植”保留上游数据结构、算法及相关测试。“改接”表示已有业务保留，只更换装配处。每一行的用例是后续切换时的验收入口，不代表该功能已迁移。测试路径均相对 `tests/`。

| 用户行为 | 实现来源与取舍 | 新接入点 | 验收入口 |
| --- | --- | --- | --- |
| 找会话、选分支、续写、导入新身份、离线浏览 | 移植 `core/session-manager.ts` 及 `test/session-manager/`、`test/session-context-edit.test.ts`（测试相对包目录）。改接 opi 目录索引和历史投影 | GUI `catalog/`、`projection/history.ts`、`session/files.ts` | 本组样本、`gui/host/{catalog,projection,storage}/` |
| 压缩后续聊、分支摘要、导出 | 移植 `core/compaction/`、`core/session-export.ts`、`core/export-html/`，用原生会话树，不重建一份导出状态 | 会话操作、GUI 文件动作 | `gui/host/session/compaction-cases.ts`、上游 `test/{agent-session-compaction,compaction-serialization,export-html-system-messages}.test.ts` |
| 启动、恢复、信任决策、工作区切换 | 移植 `core/{settings-manager,trust-manager}.ts` 所需语义。把 opi `GuiHost.start()` 与 `harness/runtime/cli.ts` 的公共选项改接共享入口，界面先能答复信任交互 | `harness/runtime/`、GUI `session/project-trust.ts` | `gui/host/host.test.ts`、`cli/ssh.test.ts` 的信任与选项优先级 |
| 自定义和内置模型、凭据、思考等级、重载、llama.cpp | 移植 `core/{model-config,provider-composer,model-registry,model-runtime,auth-storage}.ts` 与所用 `extensions/llama/`。改接 opi `harness/model-services/`，保留 pi-ai 协议和认证 | 会话创建、GUI `session/{models,model-services,login}.ts` | `harness/model-services/native-session.test.ts`、`gui/host/config/model-services.test.ts`、GUI 登录用例 |
| 生成指令、读取可信项目资源、技能与模板、`/system`、prune | 保留 `core/{system-prompt,skills,prompt-templates}.ts` 的数据语义。改由 opi `harness/{system-prompt,skill-context,prune}/` 直接组装，保留技能与模板发现而非 TS 扩展发现 | 每次请求准备、分支回放、命令 | 本组 HTTP 预期、`harness/{skill-context,prompt-resources,prune}/` |
| 文件、Shell、LSP、Web、审批、修参及取消 | 改接 opi `extensions/workspace-tools.ts` 的实际工具及 `approval/`。补齐上游进程树、图像处理及 diff，直调与嵌套共用工作区路由 | 会话工具执行入口 | `harness/{file-tools,shell-tools,lsp,web-tools,tool-repair,approval}/`、`gui/host/session/approval-review.test.ts` |
| Codemode、嵌套调用、仅脚本暴露 | `extensions/codemode/{execute,tool}.ts` 是宿主实现，沙箱与原始 worker 来自独立 `pi-codemode`。移植宿主行为，接 opi `tool-loadout/` 与嵌套 diff | 工具执行入口、构建资源、GUI 回放 | `gui/host/session/mcp-discovery.test.ts`、`gui/host/projection/nested-mutations.test.ts` |
| MCP 登录、服务变化、工具搜索、分支工具选择 | 保留 `extensions/{mcp,tool-search}/` 的发现/执行逻辑，与独立 `pi-mcp` 相连。改接 opi `tool-defaults/`、`tool-loadout/` | 会话工具目录、`/tools`、GUI 面板、远端 MCP | `gui/host/session/mcp-{discovery,tools,auth}.test.ts`、`harness/tool-defaults/session.test.ts`、`cli/cli.test.ts` |
| 流式显示、排队、重试、保温、取消与多会话回收 | `core/{agent-session,agent-session-runtime,cache-warmer}.ts` 中的会话行为接 `pi-agent-core`。保留 opi `GuiSession` 与 `GuiExecution` 的资源生命周期 | 会话运行事件、GUI 订阅 | `gui/host/session/{queue,recovery,multi-session}-cases.ts`、上游 `test/agent-session-retry.test.ts` |
| 标题、stats、usage、遥测、性能、通知、Discord、o-pet | 改接 opi `harness/extensions/index.ts` 中的静态服务。保留模型速度/思考偏好，指令和统计使用对应分支 | 会话事件与命令、各界面的呈现器 | `harness/{auto-title,stats,usage,telemetry,message-performance,notification,discord-presence,o-pet}/` |
| 子代理、SSH/WSL、断线只读 | 保留 opi `harness/{subagent,remote-workspaces}/` 与 `remote-worker/`。将 `--mode json -p --session` 替换为私有子进程入口，远端执行不回退宿主 | 子代理启动与取消、远程 worker 协议 | `harness/{subagent,remote-workspaces}/`、`cli/ssh.test.ts` |
| TUI 输入、渲染、命令、主题、非交互文本 | 移植所用 `modes/interactive/`、`modes/print-mode.ts` 行为，改接现有 `src/tui/` 与共享会话。不用 GUI 协议驱动 TUI | 本机与远端 CLI、`pi-tui` | `tui/{editor,chat,shell}/`、`cli/cli.test.ts` |
| 插件安装/发现、通用扩展 UI、提供方插件、对外 RPC/JSON | **删除** `core/package-manager.ts`、`core/extensions/` 的插件管理与注册机制及对应 CLI 开关，不保留旧运行时回退 | 子代理、基准、测试先移走协议消费，再删对外入口 | 删除 CLI 插件/协议断言，保留下面列出的业务断言 |

## 依赖核销入口

可用同一命令取出基准提交的逐文件清单，再与当前树比较。基准 `src scripts tests` 共 260 个文件包含包名或资源环境变量。文本命中含类型导入和清理环境变量，不能据此推断每项都是运行时加载。

```sh
git grep -l -e pi-coding-agent -e PI_PACKAGE_DIR 874395b7 -- src scripts tests
git grep -n -e 'pi-coding-agent/dist/' -e 'import.meta.resolve' -e PI_PACKAGE_DIR -- src scripts tests
```

| 类别 | 必查位置和间接依赖 |
| --- | --- |
| 包入口和类型 | `package.json`、`harness/extensions/`、GUI `session/runtime.ts` 与 `shared/protocol/`、`tui/`、Desktop `backend/services/runtime.ts` 的动态预加载。类型、测试 helper 与 benchmark 的导入也要核销 |
| 私有模块 | CLI `agent-dir-arg`，`core/{model-config,session-manager,settings-manager,system-prompt,prompt-templates,keybindings,trust-manager,mcp-servers}`，Shell 工具与渲染器，`extensions/{llama,mcp}`，交互宿主/主题，`utils/` 的路径、JSON、Shell、剪贴板、图像、MIME、更新检查和变更日志。远端从 `src/remote-worker/{command,mcp,process-group,trust}.ts` 追踪 |
| 构建时解析 | `scripts/build/{assets,app,bun}.mjs` 解析包根、版本、`dist/config.js`、Codemode 与图像 worker。目录包和单文件分别绑定资源位置，Desktop manifest 也取上游版本 |
| 复制和隐式读取 | Pi 的 README、CHANGELOG、docs、examples、交互主题和图片、HTML 模板与 vendor JS、QuickJS 和 Photon WASM。一起检查 `harness/filesystem/platform/node/embedded-documents.ts` 的嵌入文档白名单、工具说明路径、`gui/host/changelog.ts`，不仅搜索 import |
| 测试、基准、进程协议 | `tests/cli/{cli,codemode-mcp,tool-search,ssh}.test.ts` 的 JSON/RPC 客户端换成原生入口。保留工具发现、模型实际收到的图片、附件、远端执行位置等断言。`tests/rpc/smoke.test.ts` 的 ID、响应信封与 stdout 行协议删除。排队/清空/取消、命令不启动模型、Shell 输出和关闭移到会话用例。`harness/subagent/{launch,process,json-progress}.ts` 的进度与审批不能随协议删除 |
| 夹具和替换时机 | `tests/gui/helpers/session-fixture.ts` 现在用 SDK 写临时会话，`snapshot-fixture.ts` 导入 SDK 设置常量。不能用它们生成本目录样本。`tests/harness/extensions/` 的事件工厂装配可删，保留提示词、工具结果、审批和变更进度断言。检查 `scripts/workers/bench-web-tools-worker.mjs` 的 SDK 事件总线及 `scripts/bench.mjs` 的实际 CLI 调用，不要把基准自身的 JSON 报告当作 Pi 事件流 |

## 验证范围

```sh
bun run vitest run tests/gui/host/projection/{migration-baseline,history-projection,nested-mutations}.test.ts tests/gui/host/catalog/session-index.test.ts tests/harness/extensions/system-prompt-session.test.ts tests/harness/model-services/native-session.test.ts
bun run vitest run tests/gui/host/host.test.ts -t '真实文件工具回路'
bun run typecheck
```

另将本目录复制到无 `node_modules` 的临时目录，用 Node 标准库逐行解析四份 JSONL、读取工具声明并分别构造两组五次请求的预期。此检查不运行宿主。

阶段 1 在 Linux、Bun 1.4.5、Node 22.23.5 验证上述 48 个用例、1 个无窗口 GUI 宿主用例和类型检查。GUI 通过真实 `read` 工具读取 `input.txt`，比较 `read-tool.json`、配对的调用 ID 和模型收到的完整正文。基线用例在临时 HOME、代理目录和工作区运行。未读取个人会话或凭据。环境有 `ssh`、`sshd`、`Xvfb`、`xvfb-run`，未启动 SSH 服务或 Desktop 窗口，未验证真机远端或桌面显示。无 `wsl` 命令。未运行上游测试集、打包和全量 E2E。

## 阶段 2：原生会话存储

`src/harness/session/` 来自上述固定提交，不需要上游源码树。`manager.ts`、`jsonl.ts`、`projection.ts`、`types.ts` 拆自 `core/session-manager.ts`。消息构造函数来自 `core/messages.ts`，分支导出来自 `core/session-export.ts`，目录规则取自 `config.ts`、`utils/paths.ts` 和 `core/session-manager.ts`。目录摘要扫描沿用 opi 自身的流式实现，与完整回放共用逐行解析，不为列出文件而加载整棵树。

- **打开与追加：** 打开不补 LF，不改写旧头，也不初始化零字节文件。首条聊天消息将此前暂存的模型等条目一并写入。已有记录只追加，必要时在首次追加前隔开未终止的尾行。写入同步完成，文件句柄不跨操作保留。
- **回放：** 先选父链，再应用压缩保留区和该分支的上下文编辑。普通自定义状态不产生模型消息。opi 的 prune/restore 仍针对所选分支过滤调用与结果，GUI 保留原文与嵌套差异。v1 缺失的条目 ID 按记录顺序在内存中稳定生成，v2 的 `hookMessage` 也只在内存中解释。这两种早期格式只在合成样本的副本上验证，不代表所有历史变体。
- **身份：** GUI 原地打开保持文件和会话 ID。JSONL 导出只包含当前分支并保留附加字段。导入另建文件和会话 ID，不重新分配已有条目 ID。复制完整会话保留整树，fork 只保留指定路径并重连已清除或更名的标签。
- **运行时边界：** GUI 把同一个原生存储实例交给尚未替换的 SDK 代理运行时。`harness/runtime/sdk-session-store.ts` 只在类型边界核对公开方法，不另开文件。TUI 仍用旧宿主，本阶段没有更改 HTML 导出或模型请求的组装逻辑。

`tests/harness/session/` 从上游 `test/session-manager/{build-context,labels,file-operations,tree-traversal,custom-session-id}.test.ts` 和 `test/session-context-edit.test.ts` 移植本阶段相关断言。固定样本仍在 `tests/gui/host/projection/migration-baseline.test.ts` 验证。目录测试的预期直接写出，不再由 SDK 列表计算。

在临时 HOME、代理目录和测试工作区运行：

```sh
bun run vitest run tests/harness/session/ tests/gui/host/{catalog,projection,storage}/ tests/harness/extensions/system-prompt-session.test.ts
bun run vitest run tests/gui/host/host.test.ts -t '导入|导出|复制完整会话|真实文件工具回路|分支|未打开的历史|同一历史的重命名|新建只重置|后台用量|纯 Shell|SSH 离线|删除当前离线|分叉'
bun run typecheck
```

Linux 上两组分别通过 141 和 20 个用例。覆盖新旧树的等价续写、坏尾、写失败后的父链、关闭时的历史操作、导入导出、模拟 SSH 断连，以及使用原生存储的 `patch` / `flat` 实际 HTTP 请求。另对 `src/harness/session/*.ts` 单独运行严格类型检查。未运行可见界面、真实 SSH/WSL 或打包测试，也未验证旧 TUI 与新存储交替续写 v1/v2 文件。

## 阶段 3：共享启动与原生请求

当前结果见[阶段 3 最终验收](#阶段-3-最终验收)。以下按迁移顺序保留各次验证的范围和结果。

`harness/runtime/application.ts` 为 GUI 启动和打开历史文件选择会话存储。GUI 先发布会话身份，再经 `ProjectTrust` 获取信任答复，最后加载项目设置和资源。并发启动共用一个首会话。信任决策不再执行用户或项目的扩展回调。

`harness/runtime/local-session.ts` 使用同一存储和项目决策，直接创建 `pi-agent-core` 的 `Agent`。模型选择、请求选项和工具回调使用同一次加载的 `models.json`，协议仍由 `pi-ai` 处理。移植代码来自本文开头固定的提交，原路径见各文件首行。

切换 GUI 发送路径前，分别验证了两组行为：

- **原生会话：** `tests/harness/runtime/local-session.test.ts` 将旧 SDK 包入口替换为一旦加载即抛错的模块。`patch` / `flat` 各比对五次完整 HTTP 请求。另测旧分支的真实 `read`、压缩后的空工具集、项目与个人指令及技能的作用域、GUI 原始历史投影，以及取消后等待 `agent_end` 订阅者结算。
- **切换前的 GUI 宿主：** 启动中连接的客户端能看到信任请求。拒绝可记为不信任，关闭宿主不写入决定。GUI 直接处理 `/tools`、`/stats` 和 `/telemetry`。工具选择不再等待扩展注册控制器，仍从 SDK 会话读取工具目录。其他扩展命令、运行状态和消息发送仍依赖 SDK，真实 GUI 文件回路尚不构成原生续聊验收。未引入按工具选择或模型切换运行时的机制。

Linux 临时 HOME 和代理目录中的验证命令：

```sh
bun run vitest run tests/harness/runtime/ tests/harness/model-services/ tests/harness/tool-defaults/ tests/harness/extensions/system-prompt-session.test.ts tests/gui/host/{catalog,projection}/ tests/gui/host/config/model-services.test.ts
bun run vitest run tests/gui/host/host.test.ts -t '读取历史不执行|历史会话等待信任|启动信任请求|真实文件工具回路|补选启动工作区|已移除模型|失效工作区|分支|未打开的历史|未变化'
bun run typecheck
```

两组分别通过 217 和 21 个用例，类型检查通过。未验证发布构建、真实 SSH/WSL 或可见窗口。

后续拆分了 `GuiTranscript`。原生 `read` 用例与 GUI 发送路径现在使用同一份流式投影。用例核对流中的工具 ID、最终文本、已结束工具从进度区移除，以及重开后原始历史仍可见。工具选择用例覆盖重载前未发送的修改、MCP 和内置预设。无窗口 GUI 用例另测三个界面命令不发送模型请求。

默认工具和启动取消的断言已统一：无命名预设时默认不启用 `subagent`。信任交互期间主动关闭宿主时，`start()` 正常结束，未信任项目代码不执行，也不保存信任决定。

`tests/gui/host/session/branch-resume.test.ts` 从 GUI 打开 `tree.jsonl` 的临时副本，定位 `edited`，选择模型并启用 `read`。切换前，`patch` 和 `flat` 各发送三次实际 HTTP 请求：请求工具、回传工具结果、重启宿主后续聊。用例核对流式工具 ID、原始历史、文件前缀、恢复的模型和工具，以及最后一轮只新增回复与用户消息。GUI 的 `/system` 命令和面板直接读取同一份指令。首次预览、等待审批时查看、空闲时回放均不发送额外请求。原生队列用例验证引导先于跟进发送，取回并取消的消息不进入 HTTP 或 JSONL。

**缓存保温：** 旧实现会把普通聊天省略输出上限的规则也用于保温请求。GUI 与原生会话现在保留 `pi-ai` 为保温请求生成的上限。Chat Completions 的两种上限字段和 Responses 的上限均通过实际 HTTP 比对：预期值取自同版本适配器直接发出的保温请求，测试不写死协议下限。另验采样参数和 `extraBody` 不会放大保温预算，GUI 重载后若 `dropParams` 删除实际使用的上限字段，测试服务只收到普通聊天请求。后台用量单独落盘，关闭后不再请求。

切换前运行上述第一组测试并加入 `tests/gui/host/session/branch-resume.test.ts`，224 个通过，2 个跳过。`host.test.ts` 定向覆盖启动、默认工具、命令、审批、队列、恢复和保温，19 个通过。`bun run typecheck` 通过。当时 GUI 仍通过 SDK 的 `AgentSession` 发送消息。

### GUI 切换后的本地旧分支续聊

`openWorkspaceSession()` 打开本仓库的 `WorkspaceSession`，每个 GUI 会话只有一个 `Agent` 和一个 JSONL 写入方。会话事件处理来自固定提交的 `core/agent-session.ts`，拆在 `src/harness/runtime/session/`。请求投影、指令差异和消息写入与 `LocalSession` 共用 `session-turn.ts`。`read` 直接使用工作区执行器，工具调用仍经过会话审批。

`branch-resume.test.ts` 禁止使用 SDK 会话发送消息，也禁止用 SDK 包装 `read`。每种模型各发四次 HTTP 请求：请求 `read`、回传工具结果、重开后续聊、修改 `AGENTS.md` 后再续聊。未改指令时请求只增加上一条回复与新的用户消息。修改后 `patch` 追加指令差异，`flat` 替换首条指令。不受信任工作区的 `.pi/SYSTEM.md` 未进入请求。最后一轮阻塞 `agent_end` 订阅者，验证关闭宿主会等待结算。再次读取 JSONL，原前缀未改，最后一问一答仍在 `edited` 分支上。

```sh
bun run vitest run tests/gui/host/session/branch-resume.test.ts tests/harness/runtime/local-session.test.ts
bun run vitest run tests/gui/host/host.test.ts tests/gui/host/session/ tests/harness/runtime/ tests/harness/extensions/system-prompt-session.test.ts
bun run typecheck
```

第一组 14 个用例全部通过，类型检查通过。第二组 218 个通过、4 个跳过、1 个失败：启动更新日志用例要求 1.9.1 条目含文档链接，实际只有 1.9.0 条目含该链接，链接指向对应的 1.9.0 标签。

### 替换会话服务工厂、设置和请求选项

GUI 不再调用 `createAgentSessionServices()`。它和原生会话用 `WorkspaceSettings.open()` 先读取个人设置，取得信任决定后才读取项目设置。修改个人设置时，在文件锁内重读并只更新所改字段。`runtime/settings.test.ts` 验证两个会话同时保存嵌套字段时不会覆盖对方的修改。项目不能用自己的设置授予信任或开启缓存保温。

GUI 在工作区内读取 `SYSTEM.md`、`APPEND_SYSTEM.md` 和 `AGENTS.md`。工具面板直接读取会话工具目录与隐藏声明，不创建 SDK 命令上下文。`model-services/scope.ts` 从同一批可用模型解析个人与会话范围。GUI 的 `extraBody`、`dropParams` 和用户切换模型时的默认思考等级不再通过扩展注册。候选查询和请求选项共用 `SessionModelConfig` 的配置快照，但 SDK 的模型目录仍会自行读取 `models.json`。

`branch-resume.test.ts` 在宿主启动前拦截公开和私有服务工厂、SDK 会话发送、设置创建、模型范围解析、三个指令读取方法，以及对 `read` 的工具包装。用例在关闭后核对拦截次数为零，避免被后台异常处理掩盖。测试服务还核对四次请求都包含配置中的附加字段，不包含显式删除的字段或未信任项目的指令。

最终运行：

```sh
bun run vitest run tests/gui/host/host.test.ts tests/gui/host/session/ tests/gui/host/config/model-services.test.ts tests/harness/runtime/ tests/harness/model-services/ tests/harness/extensions/system-prompt-session.test.ts tests/harness/tool-defaults/ tests/harness/remote-workspaces/file-tools.test.ts
bun run typecheck
```

23 个文件，341 个用例通过，12 个跳过，类型检查通过。此前失败的更新日志用例改用含相对文档链接的两版日志样本，逐条核对链接中的版本，未修改产品的链接转换逻辑。

**替换工具装配前**，在同一用例的一次性跟踪中，`patch` 和 `flat` 都实际调用了 `ModelRuntime.create`、`DefaultResourceLoader.reload`、`createToolSearchExtension`、`createCodemodeExtension` 和 `ExtensionRunner.emitBeforeAgentStart`。仅向模型声明 `read` 不会取消这些启动注册。工具搜索、Codemode、MCP 和技能仍参与工具目录或指令装配，不能直接跳过。当时未切换 TUI，也未验证发布构建或真机 SSH/WSL。

### 工具声明和脚本目录

`src/harness/tool-loadout/` 接管固定提交 `extensions/{codemode,tool-search}/{index,tool}.ts` 的声明、可见性和搜索加载。排名与目录格式使用显式依赖 `pi-codemode@1.9.1`。GUI 直接绑定会话目录，CLI 的扩展调用同一实现。脚本参考来自同一提交的 `packages/coding-agent/docs/codemode.md`。

旧分支用例禁止 SDK 注册 `read`、`codemode` 和 `tool_search`，也禁止 SDK 包装 GUI 工具。`mcp-tools.test.ts` 核对实际搜索、直接与嵌套调用、项目设置的信任边界，以及首次 `/system` 预览与 HTTP 请求一致。`script-directory.test.ts` 将测试工作区与系统临时目录分开，真实执行 `read` 后请求 `write`。只有批准才写入，拒绝和取消均不落盘。批准后关闭并重开宿主，恢复两个子调用和写入 diff，模型只收到脚本输出。

本轮验证命令：

```sh
bun run vitest run tests/gui/host/host.test.ts tests/gui/host/session/{branch-resume,mcp-tools,script-directory}.test.ts tests/gui/host/projection/nested-mutations.test.ts tests/harness/{runtime,tool-defaults,approval} tests/harness/extensions/system-prompt-session.test.ts
bun run typecheck
bun run build:tui && bun run vitest run tests/cli/tool-search.test.ts tests/cli/codemode-mcp.test.ts
```

宿主和共享逻辑的 25 个文件中，621 个用例通过，8 个跳过。类型检查和本机 TUI 构建通过。使用新二进制运行的 6 个 CLI 用例全部通过。未运行窗口或浏览器测试。

该轮验证时，`ModelRuntime`、`DefaultResourceLoader`、其余扩展的事件和工具仍参与 GUI 续聊。脚本执行仍加载 SDK 的 QuickJS 宿主执行器，嵌套调用调度也未迁移。脚本业务用例通过不等于阶段 4 已完成。

### GUI 直接加载技能与模板

`project-resources/{catalog,markdown-paths}.ts` 和 `prompt-resources/template.ts` 接管固定提交 `core/{package-manager,resource-loader,prompt-templates}.ts` 中的 Markdown 路径筛选、优先级和模板展开。GUI 不扫描或执行外部扩展。其余仓库内置服务仍由 SDK 的 `loadExtensionFromFactory` 初始化。`branch-resume.test.ts` 在启动前禁止 `DefaultResourceLoader.reload` 和 `ExtensionRunner.emitResourcesDiscover`，实际 HTTP 请求验证未信任项目的同名模板不会覆盖个人模板。

`markdown-resources.test.ts` 从没有项目资源的工作区启动，再添加祖先模板。重载时分别答复信任与拒绝，核对命令、显式模板目录、禁用规则、参数展开和模型看到的技能描述。宿主重载与关闭用例不再从磁盘加载测试插件。用真实 MCP 调用验证父脚本的实时子调用和取消后的落盘顺序。

```sh
bun run vitest run tests/gui/host/ tests/harness/runtime/ tests/harness/skill-context/ tests/harness/prompt-resources/ tests/harness/extensions/system-prompt-session.test.ts tests/harness/remote-workspaces/
bun run build:remote-worker && OPI_TEST_SSHD=1 bun run vitest run tests/gui/host/host.test.ts -t 'SSH (续聊从远端|项目新增模板)'
bun run build:tui && bun run vitest run tests/cli/tool-search.test.ts tests/cli/codemode-mcp.test.ts
bun run typecheck
```

Linux 上第一组 454 个通过、45 个跳过。另用新构建的 worker 和本机回环 SSH 单独运行 2 个宿主用例，验证信任拒绝及远端资源与同名宿主文件的隔离。TUI 构建、6 个 CLI 用例和类型检查通过。未运行浏览器、Desktop 或 WSL。浏览器用例中通过个人 `extensions/*.ts` 注入工具、提供方和命令的夹具不再适用于 GUI。迁移这些夹具时应保留界面行为断言，不重新开放外部代码加载。

### 模型凭据存储

`model-services/credentials.ts` 接管固定提交 `core/auth-storage.ts` 的文件存储。GUI 将 `FileCredentials` 交给 `ModelRuntime`，`LocalSession` 将同一实现交给 `pi-ai`。凭据仍在用户的 `auth.json`，不从工作区加载。两个会话修改同一文件时，在文件锁内读取并合并最新值。

`branch-resume.test.ts` 禁止调用 SDK 的 `AuthStorage.create()`。`patch` 和 `flat` 使用临时存储的密钥调用 `read`，重开前轮换密钥，再检查四次 HTTP 请求的认证头。原生会话另验不重开时更新密钥和启动等锁时取消。`credentials.test.ts` 验证并发轮换、取消、关闭等待、命令密钥缓存和 Linux 文件权限。GUI 登录用例通过同一文件存储验证交互与取消，未使用真实服务商账号。

```sh
bun run vitest run tests/harness/runtime/ tests/harness/model-services/ tests/gui/host/config/model-services.test.ts tests/gui/host/session/ tests/gui/host/host.test.ts
bun run typecheck && bun run build:web
```

### 原生模型目录与请求准备

`WorkspaceModels` 使用 `pi-ai` 装配模型目录、解析凭据并发送请求。GUI 读取同一份 `SessionModelConfig`，不再创建 SDK 的 `ModelRuntime`。内置目录已按约定移除 `google-ai-ultra`，不修改 `auth.json` 或已有会话。`branch-resume.test.ts` 同时检查普通 Google、Vertex 和临时配置的提供方仍在目录中。

GUI 直接准备用户输入、手动技能披露和自动标题。`WorkspaceMcpRuntime` 按信任策略读取服务配置，在首轮按需等待直接声明的工具，将工具发布到会话目录，重载和关闭时结清连接与登录任务。旧分支测试禁止 SDK 的 `emitInput`、`emitBeforeAgentStart`、提供方请求/请求头钩子、保温决策、模型目录创建和 MCP 扩展工厂。MCP 的底层连接、OAuth、工具定义与结果转换仍有 SDK 私有依赖。

```sh
bun run vitest run tests/gui/host/session/{branch-resume,mcp-tools,script-directory}.test.ts
bun run typecheck
bun run build:tui && bun run vitest run tests/cli/tool-search.test.ts tests/cli/codemode-mcp.test.ts
```

Linux 上的 30 个定向 GUI 用例和 6 个 CLI 用例通过，类型检查通过。扩大到 GUI 宿主、模型服务、信任、技能、prune、自动标题、远程工作区和 Web CLI 等测试时，613 个通过、47 个跳过、1 个失败。失败的是 `patch` 旧分支请求数断言：记录 HTTP 路径后确认，统计面板请求的 `/tokenize` 和 `/v1/tokenize` 也进入了 `startModelServer` 的聊天记录，并推进了模拟工具回复的序号。需要让夹具按路径响应，保留四次聊天请求、工具调用 ID 和认证头的断言。本轮未验证可见窗口、Desktop 或真实 SSH/WSL。

### 阶段 3 最终验收

GUI 使用共享的 `openWorkspaceSession` 打开本地会话。`WorkspaceSession` 直接装配内置工具和命令，把 Agent 事件交给会话服务，不再为这条链路创建 `ExtensionRunner` 或调用 `loadExtensionFromFactory`。

Vitest 的 `native-session` 项目将旧 SDK 包入口及私有路径替换为一旦加载就报告测试失败的模块。两个测试文件都使用临时用户目录：

- `branch-resume.test.ts` 从真实 `GuiHost` 发起并发启动。后来连接的客户端能看到信任请求。拒绝只保存不信任，关闭不写决定，两次启动只创建一个首会话。`/system` 在新会话预览指令，在请求期间返回实际投影，空闲时回放分支上保存的指令。
- 同一宿主测试在 `tree.jsonl` 副本上选择 `edited` 分支。`patch` 和 `flat` 各比对四次完整聊天请求：调用 `read`、回传结果、重开续聊、修改 `AGENTS.md` 后续聊。分词探测不计入聊天序列。模型没有看到兄弟分支或已裁剪的输出，GUI 重开后仍能显示原始内容。关闭宿主会等待最后一轮 `agent_end` 订阅者结算，原文件前缀和最后一问一答均保留。
- `local-session.test.ts` 经同一个 `openWorkspaceSession` 比对阶段 1 的五次请求基线，另验空工具集、资源作用域、凭据轮换、排队和取消后写入。

```sh
bun run vitest run --project native-session
bun run vitest run tests/gui/host/ tests/harness/{runtime,model-services,tool-defaults,discord-presence,o-pet,notification,usage,project-resources,telemetry,subagent}/ tests/harness/extensions/system-prompt-session.test.ts tests/harness/remote-workspaces/file-tools.test.ts tests/tui/{views/system-prompt,shell/extension}.test.ts
bun run typecheck
```

Linux 上，禁止加载旧 SDK 的 18 个用例全部通过。包含这 18 个用例的回归测试共 73 个文件，628 个用例通过、14 个跳过。类型检查通过。本次未运行浏览器、Desktop 窗口或真实 SSH/WSL。此结论限于本地启动与旧分支续聊，不代表压缩、HTML 导出或 TUI 已脱离 SDK。

## 阶段 4：工具执行与 Codemode

`WorkspaceSession` 静态装配文件、Shell、Web、技能工具和 LSP 命令。直接调用和脚本调用均由 `pi-agent-core` 先修参、再校验，随后经过同一审批和工作区执行器。脚本目录只包含允许嵌套调用的工具。`src/harness/codemode/` 接管固定提交中的脚本宿主，使用独立的 `pi-codemode` worker 和 QuickJS WASM。TUI 与无界面 CLI 仍通过扩展接入同一个脚本宿主。TUI 渲染、HTML 导出和其余 SDK 依赖不在本阶段切换。

- GUI 实际请求只声明 `codemode`、`skill` 和 `subagent`，脚本通过 `api()` 查询 `read`。`read` 和 `write` 都使用需要修复的参数。批准后模型只收到脚本输出，遥测记录两个子调用的修复状态和父 ID。关闭并重开后，GUI 仍能展开子调用与写入 diff。拒绝、取消和脚本超时都不写目标文件。
- 模型用例使用本地测试提供方验证 `models.*` 选择、分类、图片生成和 `image()` 输出。独立二进制用例将 worker 上限设为 1，超时终止嵌套 Shell 后，下一段脚本仍可编辑同一文件。

```sh
bun run vitest run tests/gui/host/session/{script-directory,branch-resume,mcp-tools,approval-review}.test.ts tests/gui/host/projection/nested-mutations.test.ts tests/harness/{runtime/codemode-models.test.ts,telemetry,tool-repair}
bun run build:tui && bun run vitest run tests/cli/cli.test.ts tests/cli/codemode-mcp.test.ts -t codemode
bun run build:remote-worker && OPI_TEST_SSHD=1 bun run vitest run tests/gui/host/host.test.ts -t 'SSH 工作区与本机会话隔离执行'
bun run typecheck
```

Linux 上三组分别通过 74、19 和 1 个用例，类型检查通过。另构建了 TUI 目录包并用其运行 Codemode MCP 图片用例。未运行可见窗口或 WSL。扩大测试时，`structure-integration.test.ts` 有 7 个失败，`composition.test.ts` 有 1 个 SDK 重复释放失败。在未修改的 `HEAD` 副本上均复现，未计入阶段 4 通过数。

## 阶段 5：MCP、工具搜索与分支选择

[移植文件和原始 MIT 许可](../../../src/harness/workspace/mcp/UPSTREAM.md)列出了固定版本的源码路径。Web 和 Desktop 本地会话通过 `WorkspaceMcpRuntime` 装配独立的 `pi-mcp`。同一服务的一批工具只发布一次目录，服务配置、分支开关和当前已加载工具分别保留。搜索使用 `pi-codemode` 的 BM25 排名。每次模型请求前，声明与发现提示使用同一份目录。

- 原 `tests/cli/tool-search.test.ts` 和 `tests/cli/codemode-mcp.test.ts` 的业务断言迁入 `mcp-discovery.test.ts`，通过 GUI 宿主、stdio 服务和本地模型 HTTP 请求验证，不解析 Pi JSON stdout。覆盖空查询、逐次加载、候选耗尽、脚本查询和真实 PNG 文件转交，以及长结果裁剪和脚本完整内容。
- `mcp-discovery.test.ts` 和 `mcp-auth.test.ts` 在禁止加载旧 SDK 的项目中运行。覆盖项目信任、迟到与撤回、重载时替换选择、空分支重开、脚本专用 schema、进程退出、OAuth 登录与注销、凭据重用、HTTP 会话过期并发重连、资源重试和写入不重试。
- `mcp-tools.test.ts` 检查服务与单工具开关、共享资源、目录乱序刷新、审批与取消、登录中重连、换配置重载和关闭。此文件包含仍依赖旧 SDK 的手动压缩用例，保留在普通测试项目。CLI 二进制通过 `-p` 续写带 GUI 开关的分支，直接检查模型请求及命令行增减项。

在 Linux 临时 HOME 和工作区运行以下命令。

```sh
bun run vitest run tests/gui/host/session/mcp- tests/gui/host/session/script-directory.test.ts tests/gui/host/session/branch-resume.test.ts tests/harness/tool-defaults/ tests/gui/frontend/features/mcp/mcp-config.test.ts tests/tui/views/tool-defaults/ tests/gui/host/host.test.ts tests/gui/host/projection/nested-mutations.test.ts tests/harness/runtime/local-session.test.ts tests/harness/extensions/system-prompt-session.test.ts
bun run build:tui
bun run vitest run tests/cli/cli.test.ts -t 'defaultTools|CLI 续写 GUI|opi 默认集合|--tools .*沿用'
bun run typecheck
```

第一组通过 309 项，跳过 7 项。TUI 构建成功，CLI 筛选的 16 项全部通过。类型检查通过。未运行浏览器、可见窗口或真实 SSH/WSL。远端传输和 TUI 宿主分别留待阶段 7、8。

## 阶段 6：日常 GUI 会话

- `native-session` 项目禁止加载旧编码代理包，覆盖模型服务、GUI 会话、模型配置编辑、系统提示词和本地请求，共 208 项。`host.test.ts` 还加载远端工作区模块，继续在普通项目中运行，157 项通过，包括本机临时 SSH 服务的 5 项测试。
- `daily-session.test.ts` 通过 GUI 编辑同一服务下的 Chat Completions 和 Responses 模型，使用两个本地 HTTP 地址核对模型、工具、输出上限和请求字段。重载后通配符包含新模型，重开保留选定模型、思考等级和工具。删除配置后重新选择可用模型。`native-session.test.ts` 另检查 Anthropic 端点、内置目录覆盖顺序、OAuth 和刷新能力。llama.cpp 登录使用模拟路由器响应，检查凭据落盘、目录更新与注销。
- `local-session.test.ts` 读取旧压缩叶。`daily-session.test.ts` 检查新压缩条目的 system 快照、用量、保留边界、重新打开后的实际请求，以及编辑保留消息再压缩时对上一份摘要的使用。覆盖 `!` 和 `!!`、非零退出与截断日志、分支摘要、JSONL 当前分支与 HTML 整树、关闭登录、503 重试调用工具和退避期间停止。
- Web 从打包的单文件启动。浏览器测试用 `/prune` 补全、`/name` 输入和 `/skill` 通知替换外部测试扩展，下载后直接打开 HTML 检查工具输出和回复。另在断网的无头 Chromium 中打开分支导出文件，切换到兄弟分支并核对正文。Desktop 检查 Linux AppImage 解包目录含导出模板，并在 Node 模式运行打包后端。

在 Linux 临时 HOME、代理目录与工作区执行以下验证。模块来源和许可见[会话运行时记录](../../../src/harness/runtime/UPSTREAM.md)。

```sh
bun run typecheck
bun run build:remote-worker
bun scripts/build.mjs tui web desktop
OPI_TEST_SSHD=1 bun run vitest run tests/gui/host/host.test.ts tests/gui/host/session/ tests/gui/host/config/model-services.test.ts tests/harness/model-services/ tests/harness/extensions/system-prompt-session.test.ts tests/harness/runtime/local-session.test.ts tests/harness/approval/ --reporter=verbose
bun run vitest run tests/harness/runtime/settings.test.ts tests/harness/extensions/{composition,thinking-preferences}.test.ts tests/harness/{auto-title,discord-presence,message-performance,o-pet,stats,usage}/ tests/gui/host/web-server.test.ts
bun run playwright test --config playwright.gui.config.ts tests/gui/frontend/app/browser.e2e.ts --project=desktop -g '真实工具|运行时引导'
bun run test:desktop tests/desktop/desktop-runtime.integration.ts
```

类型检查和构建通过。两组 Vitest 分别通过 754 项和 151 项，跳过两项 Windows 审批和一项 Windows 桌宠端点用例。无头 Web 两项、Desktop 无窗口一项通过。Playwright 使用本机已有的 Chromium Headless Shell 1255。未启动可见窗口，未连接生产模型服务或运行 WSL。

## 阶段 7：子代理与远程工作区

- 子代理与 GUI 共用 `openWorkspaceSession`。子进程从本机回环通道获取委派时的模型、思考等级、工具和任务，向父会话请求审批，按行发送增量事件和最终消息。独立 JSONL 留在宿主的父工作区目录。子代理和远程工作区测试已纳入禁止加载旧编码代理包的 `native-session` 项目。
- `remote-subagent.test.ts` 在宿主状态目录、SSH 项目根目录和远端子目录放置不同的指令和文件。对照本地模型服务器收到的 6 次 HTTP 请求，核对个人指令、远端项目指令、工具声明、远端文件内容和父子历史隔离。项目 MCP 在远端子目录执行，全局 MCP 使用宿主配置。断线期间命令失败且宿主没有写入。重连后会话 ID 不变，`pwd` 返回远端根目录，子会话从 JSONL 回放。
- GUI 宿主覆盖审批拒绝、父会话取消、等待审批超时和断线只读历史。打包的 Web 入口与 Desktop Utility Process 共用同一项拒绝写入的任务，检查工具进度、中文回复、用量、独立 JSONL 和磁盘状态。Desktop 宿主在输出管道读完后转发退出码。

在 Linux 临时 HOME、代理目录和工作区执行以下验证。SSH 使用本机临时 sshd 和独立密钥，Desktop 使用隔离的 Xvfb，无可见窗口。

```sh
bun run typecheck
bun run build:remote-worker
bun run build:tui
bun run build:web
bun run build:desktop
bun run tar:desktop --dir
OPI_TEST_SSHD=1 OPI_GUI_TEST_BINARY="$PWD/dist/web/opi-web" bun run vitest run tests/harness/subagent tests/harness/remote-workspaces tests/gui/host/host.test.ts tests/gui/host/session/ tests/gui/host/projection/subagent-runs.test.ts tests/desktop/desktop-services.test.ts tests/web/web-child.test.ts tests/harness/runtime/local-session.test.ts tests/harness/model-services/ tests/harness/approval/
OPI_TEST_SSHD=1 bun run vitest run tests/cli/ssh.test.ts
bun run vitest run tests/cli/cli.test.ts -t '子代理|通用委派'
xvfb-run -a bun run playwright test --config playwright.desktop.config.ts tests/desktop/desktop-runtime.integration.ts
```

类型检查、四个构建目标和 Desktop 目录打包通过。第一组 Vitest 通过 822 项。当前环境没有 WSL、原生 Windows OpenSSH 和仅支持 PowerShell 的远端目标，这 3 项及 2 项 Windows 审批测试跳过。CLI 的 20 项 SSH 用例和筛选出的 4 项委派用例通过。Desktop 无窗口测试 2 项通过。TUI 与外部 CLI 入口切换留在阶段 8。

## 阶段 8：TUI 与文本 CLI

`src/tui/main.ts` 先解析参数，经 `initializeApplication`、`startApplication` 和 `openWorkspaceSession` 打开原生会话。`src/harness/runtime/commands.ts` 提供两端的命令目录、补全和统计。终端使用 `pi-tui`、本地编辑器、对话框和消息组件，文本模式直接等待会话结束。移植来源和许可见 [UPSTREAM.md](../../../src/harness/runtime/UPSTREAM.md)。

| 清单 | 原生入口与核对方式 |
| --- | --- |
| 提示词、用户与项目资源、模型、思考偏好 | `runtime/{open-session,session-services}.ts` 和 `model-services/` 装配会话。CLI 和 SSH 用例检查实际请求、配置目录、项目权限和附件顺序。终端用本地 HTTP 路由服务验证 `/llama` 加载。 |
| 文件、Shell、Web、审批、修参、LSP、技能、委派 | `bindings/` 和 `remote-workspaces/bindings/` 提供静态服务。`runtime/session/workspace-tools.ts` 统一直接和嵌套执行。业务测试直接调用服务或原生会话，委派保持阶段 7 的私有通道。 |
| 工具选择、MCP、Codemode | `runtime/session/{selection,loadout,mcp}.ts` 处理分支、默认值和命令行约束。实际服务覆盖直接工具、通配符、排除和关闭选项。Web 测试用本地 MCP 进程验证嵌套进度、差异和恢复。 |
| 标题、剪枝、速度、用量、统计、性能、遥测、通知、Discord、o-pet | `WorkspaceSession`、`SessionBindings` 和工作区服务直接消费会话事件。对应的 harness、GUI 宿主和 TUI 用例检查分支状态和界面输出。 |
| 终端输入与恢复 | Linux 伪终端运行源码和独立二进制，验证启动输入、粘贴、面板、队列取回、普通及全屏重载、新会话、图片、公式、退出与 SSH 续聊。编辑器和命令测试检查旧改键、含空格和撇号的导入路径、工作目录失效时的取消和复制。 |
| 删除的入口 | 删除插件发现、工厂、包管理和公开 JSON/RPC 模式。CLI 测试放置能写入标记的外部脚本，验证旧参数拒绝、正常启动也不执行。设置中的 `extensions` 仅保留内置功能筛选。基准直接调用服务或观察真实请求。 |

[入口对照](../../gui/host/session/terminal-parity.test.ts) 保留 `tree.jsonl` 两个分支，调整条目顺序使 `restored` 成为末尾叶子。TUI 和 GuiHost 分别打开独立副本，在同一工作区选择“仅本次信任”。断言两端恢复同一分支、模型和思考等级，首个模型 HTTP 请求含项目指令及工具声明且完整相等。随后 GUI 读取 TUI 的回复并追加消息，TUI 再次打开同一文件检查 GUI 的追加内容。

```sh
bun run typecheck
bun run build:tui
bun run build:web
bun run build:desktop
OPI_TEST_SSHD=1 bun run vitest run tests/tui tests/harness tests/gui/host tests/cli tests/desktop --maxWorkers 5
bun run playwright test --config playwright.gui.config.ts --project=desktop --workers=3 codemode.e2e.ts model-catalog.e2e.ts routed-model.e2e.ts multi-session.e2e.ts heic-attachments.e2e.ts
xvfb-run -a bun run playwright test --config playwright.desktop.config.ts tests/desktop/desktop-runtime.integration.ts
bun scripts/bench.mjs --suites=startup,agent-loop --runs=1 --warmups=0
bun scripts/bench-file-tools.mjs --runs=3
bun scripts/bench-web-tools.mjs --runs=3
```

Linux 下使用隔离 HOME。类型检查、三个构建及基准均通过。Vitest 通过 2,287 项，跳过 29 项，包含本机真实 SSH 服务的续聊验证。无头 Web 9 项、无窗口 Desktop 2 项通过。本机没有 Playwright 指定的 Chromium headless shell 1259，使用临时浏览器目录映射到已安装的 1255。浏览器测试在事件流中补充路由模型与标签展示字段，真实路由选择和模型请求由原生宿主测试验证。未运行可见 Electron 窗口、Windows、WSL 或 macOS 测试。旧包的安装、打包和 GUI 更新说明依赖留给阶段 9。
