# 编码代理迁移基线

这组数据固定迁移前 opi 的行为。JSONL 均为手写样本，每行一个 JSON 对象。`read-tool.json` 是 GUI 首个真实 `read` 工具的 HTTP 声明。`requests.ts` 只组装预期 HTTP 请求，不导入任何包。不要用迁移后的实现重新生成预期。现有集成测试通过旧宿主**执行被测操作**。替换宿主时保留同一批输入和断言，不并行运行两个宿主来计算差异。

## 源码与许可

- opi 基准提交：`874395b7a15baafc9734050a9958b03f0bb52d83`。本机安装的 `@earendil-works/pi-coding-agent` 为 `1.9.1`。同一安装中的 `pi-agent-core`、`pi-ai`、`pi-schema`、`pi-tui`、`pi-mcp`、间接依赖 `pi-codemode` 均为 `1.9.1`。`package.json` 固定六个直接 Pi 依赖，不依赖被忽略的本机 `bun.lock` 固定版本。
- [npm 发布证明](https://registry.npmjs.org/-/npm/v1/attestations/@earendil-works%2fpi-coding-agent@1.9.1) 指向 `refs/tags/v1.9.1`，其中 `resolvedDependencies[0].digest.gitCommit` 与检出的提交均为 `85d8aa1104042064da11f68c1f77cbd931dbb769`。发布 tarball 的实测 SHA-512 为 `200cc7b3e81346ba395bcbd82977a23f6317e9781f8dc4dd4cefdb7e5410451765633e63ddc407012d70a499ded7f90108ec93c6718cc6a9a4e43a501d99262f`。
- [上游源码与测试](https://github.com/earendil-works/pi/tree/85d8aa1104042064da11f68c1f77cbd931dbb769/packages/coding-agent)。下表中的上游路径相对 `packages/coding-agent/src/`。上游根 [LICENSE](https://github.com/earendil-works/pi/blob/85d8aa1104042064da11f68c1f77cbd931dbb769/LICENSE) 是 MIT，`Copyright (c) 2026 Earendil Inc.`。阶段 1 未移入上游实现。阶段 2 的来源和验证见下文。不要将第三方 WASM、字体或模板的许可推定为上游根许可。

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
| Codemode、嵌套调用、仅脚本暴露 | `extensions/codemode/{execute,tool}.ts` 是宿主实现，沙箱与原始 worker 来自独立 `pi-codemode`。移植宿主行为，接 opi `tool-loadout/` 与嵌套 diff | 工具执行入口、构建资源、GUI 回放 | `cli/codemode-mcp.test.ts`、`gui/host/projection/nested-mutations.test.ts` |
| MCP 登录、服务变化、工具搜索、分支工具选择 | 保留 `extensions/{mcp,tool-search}/` 的发现/执行逻辑，与独立 `pi-mcp` 相连。改接 opi `tool-defaults/`、`tool-loadout/` | 会话工具目录、`/tools`、GUI 面板、远端 MCP | `cli/tool-search.test.ts`、`gui/host/session/mcp-tools.test.ts`、`harness/tool-defaults/session.test.ts` |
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

`src/harness/session/` 来自上述固定提交，不需要上游源码树。`manager.ts`、`jsonl.ts`、`projection.ts`、`types.ts` 拆自 `core/session-manager.ts`。消息构造函数来自 `core/messages.ts`，分支导出来自 `core/session-export.ts`，目录规则取自 `config.ts`、`utils/paths.ts` 和 `core/session-manager.ts`。原版权及 MIT 全文见 [LICENSE](../../../src/harness/session/LICENSE)。目录摘要扫描沿用 opi 自身的流式实现，与完整回放共用逐行解析，不为列出文件而加载整棵树。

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
