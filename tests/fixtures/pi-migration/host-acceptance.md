# 替换编码代理宿主时的补充验收

适用版本和已有样本见[阶段 1 基线](README.md)。这里列的是 `pi-coding-agent@1.9.1` 负责、或由它和 opi 共同决定的可观察行为。**这是验收清单，不是新增用例的通过报告。** 文中的上游测试名相对[固定版本的 test 目录](https://github.com/earendil-works/pi/tree/85d8aa1104042064da11f68c1f77cbd931dbb769/packages/coding-agent/test)。有上游断言但尚未在 opi 实跑的项目，先用迁移前 opi 取证。两者不同时，以保留入口上的 opi 行为为准。

## 阶段 2：文件、分支与导出

| 触发条件 | 重构后验收 | 证据与验证入口 |
| --- | --- | --- |
| 新建后只选模型和思考等级，然后提交首条问题，模型尚未回复就退出 | 设置操作不产生会话文件。首条 user 使先前设置和问题一起落盘，不等第一条 assistant。重开能继续回答同一个问题 | 上游 `session-manager/file-operations.test.ts`。本次用安装包实测。复用 opi `gui/host/session/new-session-cases.ts` 的待发送会话检查 |
| v3 末行无换行、末行只写了一半、中间有坏行、非会话文件被当作会话打开 | 好记录可恢复，续写不会与末行粘在一起。非空且没有合法会话头时明确报错，原字节不动。空文件是另一种情况。**读时边界：**旧宿主仅打开有效但未以换行结尾的文件就会补 LF。目标是浏览只读，因此对新宿主分别检查浏览后逐字节相同、首次追加时才隔开尾行 | 上游 `session-manager/file-operations.test.ts`。无换行的完整 v3 条目、残缺尾行和非会话文件已用临时副本实测 |
| 首次建文件失败，或已有分支的一次追加失败 | 动作报错。内存叶和条目集合不前移。解除失败后再写一次，`parentId` 指向上次成功条目，重开无幽灵父节点。不要只测异常类型 | 上游 `session-manager/file-operations.test.ts`，分别有首写与后续写失败用例 |
| 同一树导航到 user、assistant，或从 user 前面 fork | 无摘要时，选 user 把原文放回输入框，位置在该消息**之前**，不自动重发。选 assistant 定位到它自身。开启摘要时检查 `branch_summary.parentId` 和 `fromId`，取消不留下半个摘要。fork 生成新身份，不移动源会话。标签改名或清除后 fork，不留指向被移除条目的父引用 | 上游 `agent-session-tree-navigation.test.ts`、`session-manager/labels.test.ts`。opi GUI `session/execution.ts:navigate` 和 `host/client.ts:fork` 是两个入口，不能只测 `manager.branch(id)` |
| 在有兄弟分支的树上导出、复制、导入 | JSONL 导出是**所选分支**，保留其条目 ID 并连好父链，不含兄弟分支。HTML 导出携带**整树和当前叶**。复制完整会话和导入下载文件也不是一件事：导入换会话 ID，源文件不变。不要把这四条路径统一成复制当前 JSONL 文件 | 上游 `core/session-export.ts`、`core/export-html/index.ts`（均相对上游 `src/`）。本次用 `tree.jsonl:restored` 实测 JSONL 导出。复用 opi `gui/host/session/recovery-cases.ts`，HTML 检查内嵌数据，不截图或比较整个 HTML |
| 用 `--session-id` 找被重命名的文件，同一存储目录放两个工作区的会话 | 精确 ID 按文件头和工作区找回，不依赖文件名。只查元数据不提前建空文件。默认会话目录和显式自定义目录分别测新建后写到哪里。列表按当前目录筛选不等于给定路径不能打开 | 上游 `session-id-readonly.test.ts`、`session-manager/file-operations.test.ts`。复用 opi GUI 共享目录索引与 CLI 会话参数用例 |

## 阶段 3、6：实际请求、恢复和结算

| 触发条件 | 重构后验收 | 证据与验证入口 |
| --- | --- | --- |
| 无 system 条目的旧对话、工具仅重排、模型切换、取消某条工具规则 | 打开旧对话不立刻补写 system。下一次真实请求才带所需指令。仅对相同工具重排不产生假更新。模型变化时检查 `<model>` 段。删除规则时也要检查旧段落确实消失。已有“添加工具 + 修改项目文件”用例不能代替删除和无变化用例 | 上游 `system-prompt-updates.test.ts`。扩展 opi `harness/extensions/system-prompt-session.test.ts` 的 HTTP 与 JSONL 双断言，同一天、相同工作区比较 |
| `custom_message.display:false`、普通 `custom`、分支摘要、压缩摘要 | `display:false` 不等于“不发模型”。普通 `custom` 状态不能当 user 文本。两种摘要发给模型时有各自的 user 文本包裹。比较请求中的角色、完整正文和顺序，不只找摘要关键字 | 上游 `core/messages.ts:convertToLlm`。在现有 `tree.jsonl` 上派生隐藏自定义消息和分支摘要两个场景 |
| 用户输入 `!` 或 `!!` 执行同一条 Shell 命令 | 两者均能作为 Shell 记录回看。只有 `!` 的命令与输出转成 user 消息发给模型，`!!` 的标记文本不进入聊天请求或压缩输入。流式工具回合中的 Shell 结果不能插进模型的调用/结果对之间。非零退出、取消和截断分别检查实际呈现，不伪造完整输出路径 | opi `gui/host/session/execution.ts` 调 SDK `recordBashResult/executeBash`。上游 `core/messages.ts`、`compaction.test.ts`。已有 opi Shell 导出再导入例，缺的是下一轮和摘要请求断言 |
| 手动加载技能时不希望触发新一轮；工具回合还没结束就有额外上下文待发送 | 手动 `/skill:…` 后没有新的聊天请求。下一轮能看见技能正文且只出现一次。若当前允许在工具运行中加载，检查技能消息不会出现在 assistant 工具调用与配对结果之间。新建会话不继承旧技能正文 | opi `harness/skill-context/commands.ts` 传 `triggerTurn:false`，上游 `core/agent-session.ts` 在回合边界提交待发自定义消息。复用 opi `new-session-cases.ts` 的手动加载流程 |
| 用户图片、工具图片、运行中排队的图片，会话中途切换 `blockImages` | 直接提交、steer、follow-up 都走相应的图片处理。启用屏蔽后，发给模型的相邻图片变成一个 `Image reading is disabled.`，前后文本保序。原有历史仍可展示图片，关掉后不是永久丢图。不要靠禁止 `read` 工具实现屏蔽 | 上游 `core/sdk.ts:convertToLlmWithBlockImages`、`agent-session-queued-images.test.ts`、`tool-result-images.test.ts`。从 GUI 设置修改，用本地模型比较请求，不固定图像编码器的字节输出 |
| 二次压缩、压缩保留区里有老摘要、`context_edit` 编辑被保留条目、压缩决定不保留任何旧消息 | 只有最新摘要和其 system 快照贡献上下文。`firstKeptEntryId` 指向压缩条目自身是合法的“零保留”。编辑作用在正确分支的目标上。摘要服务看编辑后的内容，不复活原文。检查摘要请求和压缩后首个聊天请求，这是两个不同的请求 | 上游 `session-context-edit.test.ts`、`compaction-serialization.test.ts`。复用 opi GUI `compaction-cases.ts` 的宿主流程 |
| 压缩刚结束、随后收到零用量/失败消息，然后收到有用量的成功回复 | **当前上下文用量**与**累计费用**分开断言。不要把压缩前留下的 assistant 用量当作当前用量，刚压缩后可为未知而不是零。编辑使旧估算不再可信。摘要、保温、嵌套工具用量按原归属计一次，不变成聊天消息 | 上游 `agent-session-stats.test.ts`、`session-context-edit.test.ts`。复用 opi `gui/host/host.test.ts` 的后台用量、`cli/cli.test.ts` 的 Codemode 父结果费用检查 |
| 在首个请求准备期间取消，或两条相同文本排队 | 让准备步骤可暂停，在发 HTTP 前取消，再解除暂停，不应迟到发出首个请求。排队用两条相同文本，其中一条带图。逐次消费后检查剩余队列、实际请求及 JSONL，不因文本相同误删两条。排队图片按投递时的模型限制处理 | 上游 `core/agent-session.ts` 的 `agent_start` 与 `message_start` 路径、`agent-session-queued-images.test.ts`。接 opi GUI 队列用例 |
| 服务临时过载 → 重试成功但需要调用工具 → 才给出最终答案 | `prompt()`、会话空闲和退出结清不能以第一次 assistant 结束为准。检查工具只执行一次、最终结果已落盘、排队项没有丢。第二个变体在退避期间取消，确认此后没有新请求。控制 provider 自身重试，别把底层 HTTP 重试当成宿主重试 | 上游 `agent-session-retry.test.ts`、`agent-session-concurrent.test.ts`。用可控的本地响应，不按毫秒或私有事件序列验收 |
| 上下文溢出，或者压缩时已排队下一条问题 | 溢出不走普通网络错误重试。连续溢出只尝试一次压缩并重试，不循环。压缩前的旧错误不会在重开后立刻触发同一轮压缩。阈值压缩后队列仍能继续。取消摘要不留下有效压缩快照 | 上游 `agent-session-auto-compaction-queue.test.ts`、`core/agent-session.ts:_checkCompaction`。复用 opi `queue-cases.ts` 和 GUI 取消导航/压缩用例 |
| 保温开启后换模型、改上下文、切模式、关闭会话 | 已不适用的后台请求取消或不再发出，失败刷新不计成功费用。成功保温可以追加 `usage`，不应新增一轮聊天或再次触发工具。配置能重开只是第一层，另计实际后台请求数 | 上游 `cache-warmer.test.ts`、`agent-session-stats.test.ts`。opi `settings-cases.ts` 已测设置持久化 |

## 阶段 3–6：配置、信任、资源和工具

| 触发条件 | 重构后验收 | 证据与验证入口 |
| --- | --- | --- |
| 项目设置声称应自动信任，父目录信任、子目录明确拒绝，已拒绝的项目后来没有待加载资源 | 默认信任策略只从全局读。具体目录的已存拒绝不被父目录或“无资源”自动信任覆盖。未信任不读项目配置或写其 `.pi`。仅读取空项目不新建 `.pi`。保留“仅本次”和持久决定的差异，不恢复插件决定信任的接口 | 上游 `trust-manager.test.ts`、`project-trust-saved-decision.test.ts`、`settings-manager.test.ts`。opi GUI `session/project-trust.ts:known/decide`，远端用已有模拟工作区复验 |
| 两处修改 `settings.json/auth.json`，或重新加载坏配置 | 写单个设置或退出一个 provider 不抹掉别处刚写入的键。无效 `settings.json` 重载保留上次有效设置，报告有问题的路径。`models.json` 的诊断要另测，不能假设与 settings 有同样的回退。GUI 看见一次原因，不因切会话反复刷错 | 上游 `settings-manager.test.ts`、`auth-storage.test.ts`、`models-json-error-diagnostic.test.ts`。复用 opi GUI 设置编辑冲突、模型重载及诊断入口 |
| `models.json` 中有带 `/`、`:` 或 `[]` 的 ID，两个 provider 又声明同名模型 | 精确引用先于模式匹配，合法思考后缀和 ID 自带冒号要分开测。歧义不应按枚举顺序悄悄选定。历史模型已删除时，要能看见实际替代模型。虚拟模型的选择与真正执行的模型分别恢复。显式零压缩预算不是“没配置” | 上游 `model-resolver.test.ts`、`settings-manager-compaction.test.ts`。复用 opi `recovery-cases.ts`、GUI 虚拟模型和 `harness/model-services/native-session.test.ts` |
| 通过环境变量或命令提供凭据，登录和注销相继发生 | 用不同的假值区分运行时密钥、已存凭据和配置密钥，依次去掉高优先级来源，比较服务实际收到的头。再测 `$VAR`、转义、凭据局部环境优先和命令结果去空白。环境变量变化不被永久缓存。凭据操作完成后同一 provider 的可用性已更新，不能因其他 provider 刷新慢而一直挂起。只验实际请求是否拿到预期测试值，不把凭据保存进会话或快照 | 上游 `resolve-config-value.test.ts`、`model-runtime-credential-sync.test.ts`。复用 opi GUI 登录与模型请求流程 |
| 用户与可信项目提供同名技能/模板，旁边有坏 frontmatter，同一目录同时有 `AGENTS.md` 和 `AGENTS.override.md` | 从同一工作区核对实际胜出的正文和祖先顺序，单个坏资源不吞掉正常同级资源。不可由模型调用的技能不在模型索引里。模板参数含空格、换行或字面 `$1` 时只展开一次。信任拒绝或重载移除资源后不沿用旧内容 | 上游 `resource-loader.test.ts`、`skills.test.ts`、`prompt-templates.test.ts`。opi 还增加 `.agents/prompts` 来源，以 `harness/prompt-resources/discovery.test.ts` 和远端模板用例为准 |
| 工具默认集合为空、一次未发送的手动选择、老 MCP 工具重连后 schema 变为仅脚本可用 | 首次启动、原地 `/reload`、关闭重开、切分支分别检查面板、HTTP 声明和实际可调用性。不能用“是否有工具”判断“是否有保存的选择”。旧直接调用不得绕过新限制 | **直接复用** opi `harness/tool-defaults/session.test.ts`、`gui/host/session/mcp-tools.test.ts`。不要重测 SDK 的工厂注册顺序 |
| 旧分支选过的 MCP 工具还在连接，或首轮开始前用户换了一套工具 | 对比工具在首轮之前注册和在首轮开始后才注册。未注册的名字不是可执行工具。取证时让新选择明确移除一个原已恢复工具，迟到的旧工具不能把已替换的集合改回去。记录首轮及下一轮声明，不只看最终面板 | 上游 `core/agent-session.ts:setActiveToolsByName/_startRun` 有待恢复工具的清理边界。opi `harness/extensions/mcp.ts` 另外显示待发现的命名空间，不能把提示文字当成声明 |
| MCP 长文本/资源结果、只提供资源的服务、请求发送后连接出错 | 比较模型看到的裁剪文本和脚本拿到的完整结构，不让 GUI/模型显示限制破坏脚本结果。只提供资源的服务仍能读取资源。区分临时传输错误后的资源重读与有副作用的工具调用：不能因重连接线重复执行工具。协议握手算法留给独立 `pi-mcp` | 上游 `mcp-extension.test.ts` 的结果转换、资源重试与工具不重试用例。复用 opi `gui/host/session/mcp-tools.test.ts` |
| 两个脚本竞争 worker，等待者取消，脚本修改自身存储后失败，嵌套顺序工具并发 | 取消后不迟到启动 worker 或落盘。失败脚本不提交 **Codemode 自身存储**，不要求回滚已经批准执行的外部工具。嵌套顺序工具不并发破坏文件。记录过大/不完整时不要捏造成功子调用。使用量只在父结果归集一次 | 上游 `codemode-worker-admission.test.ts`、`nested-tool-calls.test.ts`。opi `cli/cli.test.ts` 已有存储提交、图片费用、嵌套超时与审批案例，换掉 stdout 消费侧即可 |

## 阶段 8：保留的 TUI 和文本 CLI

| 场景 | 重构后验收 | 证据与验证入口 |
| --- | --- | --- |
| 管道输入、`@file`、两条位置消息一起使用 | 第一轮是 stdin + 文件文本 + 第一条消息，不拆成三个回合，剩下的位置消息仍是后续轮。`--agent-dir` 解析相对路径后，不因切 cwd 使用别的目录。`--` 后同名字符串只是输入 | 上游 `initial-message.test.ts`、`agent-dir-arg.test.ts`。复用 opi `cli/cli.test.ts` 中 stdin/附件与参数覆盖用例，新增组合输入的请求序列 |
| `-p` 模型失败、最终回复因 `length` 截断、或正常完成 | 正常退出码 0，最终失败或截断退出码 1，原因在 stderr。不能仅以“stdout 有部分文本”判成功。退出仍结清会话。不要把已排除的 JSON/RPC 信封当成验收对象 | 上游 `print-mode.test.ts`。本地服务模拟最终停止原因，单独记录 stdout、stderr、退出码与落盘文件 |
| TUI 输入一大段粘贴，打开面板再返回，期间有队列或编辑器被替换 | 输入框内可显示折叠标记，但提交的是原始多行文本，不是标记。启动尚未就绪时输入不丢也不发两次。取回队列不覆盖已有草稿。用虚拟终端，不弹窗口 | 上游 `interactive-mode-{paste,startup-input}.test.ts`。opi `src/tui/shell/session.ts` 会替换编辑器，复用 `tests/tui/editor/editor.test.ts` 的按键与提交断言 |
| 用户已改键，或 `/import` 路径含空格、引号、撇号 | 旧快捷键名能读，旧名与新名并存时新名生效，不因替换交互宿主要求用户重配。带空格的引用路径能导入，未引用文件名里的撇号不被吃掉。不存在的文件报错但 TUI 仍可用 | 上游 `keybindings-migration.test.ts`、`interactive-mode-import-command.test.ts`。在实际保留的 TUI 命令和编辑器上验收，不移植通用扩展 UI |
| 旧会话的 cwd 消失，用户从 TUI 选择恢复或取消 | 先固定当前 TUI 的选项与结果：取消不留下副本，选择 fork 不改源文件。不要把 TUI 选择的语义套到 GUI。GUI 允许离线查看、禁止向失效工作区发消息，已有用例 | 上游 `interactive-mode-resume-missing-cwd.test.ts`，opi `tui/shell/remote-resume.test.ts`、`gui/host/session/recovery-cases.ts`。远端断线不等于用户选择本地路径 |

## 验证顺序和非目标

1. **先补会丢数据或改变模型输入的样本**：坏尾续写与写失败、导航与导出范围、`!!`、图片屏蔽、二次压缩。比较临时文件原字节、当前叶、GUI 原文和本地模型实际请求。摘要模型也使用本地服务。
2. **再补时序**：用可控制完成时刻的工具/服务制造重试、取消、队列和迟到的 MCP 响应。比较请求次数、副作用次数、空闲状态与重开后的记录，不锁死回调名字、线程数或毫秒阈值。
3. **最后补界面入口**：TUI 用虚拟终端，CLI 用独立子进程。仅当宿主或低层测试无法覆盖交互差异时增加定向界面测试。

本次另外在临时 HOME 运行了 6 项已有 opi 用例：工具重开与 MCP schema 变化、恢复已移除模型、虚拟模型、纯 Shell 待发送会话以及 Shell 导出导入，均通过。这不是对表中其余项目的验证。不要从上游测试名单引入插件发现、对外 RPC、包管理、上游专用 UI 或模型供应商 SDK 内部行为。v1/v2 读时改写仍是单独记录的已知差异。
