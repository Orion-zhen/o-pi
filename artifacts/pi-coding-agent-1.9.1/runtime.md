# 会话、上下文、恢复与统计

本节上游路径相对安装包的 `dist/core/`，仓库路径默认相对 `src/harness/`。用户操作见 [GUI 入口](gui.md)，模型注册和选择见[模型清单](models.md)。表中保留上游定位，仓库侧按当前文件和调用点核对。

## 会话文件、目录和分支

|上游能力与位置|结论|opi 接入点及差异|
|---|---|---|
|持久化、内存、父会话和显式文件路径，`session-manager.js:663–739,1357–1413`|替代|`session/manager.ts` 使用 UUIDv7。`runtime/workspace.ts` 选择默认目录或远程历史目录。内存会话保留为内部能力。|
|流式读 JSONL、跳过坏行、校验头、处理空文件和缺失尾换行，`session-manager.js:91,316–446,687`|移植|`session/jsonl.ts`，`session/manager.ts`。空文件初始化和尾部分隔延后到写入，非空非法文件拒绝打开。|
|v1 增补树 ID、旧压缩索引，v2 的 hookMessage，`session-manager.js:31–89,739–748`|替代|`session/jsonl.ts`，`session/manager.ts`。使用稳定 legacy ID、内存迁移。取消打开即重写是明确取舍，见 `tests/fixtures/pi-migration/README.md`，旧格式仅有合成样本证据。|
|仅在出现对话后首写、后续追加、失败回滚叶节点和索引，`session-manager.js:820–867`|移植|`session/manager.ts`。已有会话或指定空文件另走已存在文件分支。|
|消息、模型、思考等级、用量、压缩、普通 custom、标题、custom_message、context_edit，`session-manager.js:868–1041`|移植|`session/manager.ts`，`session/types.ts`。会话标题以全树最近的 session_info 为准。|
|标签增改删、按 ID/子节点/叶查找、全树遍历、分支切换、根重置、附摘要，`session-manager.js:1043–1245`|移植|`session/manager.ts`。GUI 的导航和标签在 `src/gui/host/session/execution.ts`。|
|只复制叶的父链、重挂标签、重算压缩引用、保留父会话，`session-manager.js:1246–1356`|移植|`session/manager.ts`。整树复制另走 `forkFrom` 和 `copyEntries`。|
|最近会话、按 ID 或路径打开，`session-manager.js:450,1393,1467`|替代|`src/gui/host/client.ts` 的 `recentSession` 优先选客户端最近查看的会话，再按已加载会话的使用时间选取。`openSession` 接收路径或 ID。|
|本地与跨项目列举、搜索、按活动时间排序、可取消扫描、进度，`session-manager.js:471–645,1495`，`../main.js:368–379`|替代|`src/gui/host/catalog/{session-index,session-search,search-task}.ts` 按工作区列举并按活动时间排序。目录刷新完成后整体发布。正文搜索可取消、分批返回，`src/gui/frontend/features/sessions/session-history.tsx` 显示已扫描数和总数。|
|原工作目录缺失时继续、复制或取消，`session-cwd.js:2–45`，`agent-session-runtime.js:147`|替代|`src/gui/host/client.ts` 在目录缺失时可打开已有历史。`src/gui/host/session/execution.ts` 在发送前检查目录。可把会话复制到其他工作区。|
|新建、恢复、切会话、重绑与退出结清，`agent-session-runtime.js:147–192,329–350`|替代|`runtime/{application,open-session}.ts`、`src/gui/host/client.ts`。退出等待会话取消、MCP 关闭、服务释放、凭据写入和设置刷新。|
|从用户消息前分叉并回填原文、指定节点分叉，`agent-session-runtime.js:193–269`|移植|`src/gui/host/client.ts` 的 `fork` 默认取用户消息的父节点，返回选中的原文。`at` 保留所选节点。见 `tests/gui/host/session/multi-session-cases.ts`。|
|导入 JSONL 到会话目录并切换，`agent-session-runtime.js:278–325`|替代|`src/gui/host/session/files.ts` 的 `importSession` 创建新身份，优先使用存在的源工作区，缺失则用当前目录。见 `session/manager.ts` 的 `copyEntries`。|
|当前分支 JSONL 导出、重连父链，`session-export.js:6–31`|移植|`src/gui/host/session/files.ts` 调用 `session/export.ts` 的 `serializeSessionBranch`。通过下载事件交付，保存位置由客户端决定。|
|全树 HTML、当前叶、工具、主题与内嵌资源，`export-html/index.js:167–201`|移植|`session/html.ts`，`runtime/session/workspace-session.ts`，`assets/export-html/`。插件渲染另属删除范围。|

## 请求、消息、指令与生命周期

|上游能力与位置|结论|opi 接入点及差异|
|---|---|---|
|会话装配、目录、认证、资源、模型、诊断、首轮状态，`agent-session-services.js:53,135`、`sdk.js:145–314`|替代|`runtime/session-services.ts`、`runtime/open-session.ts`、`runtime/session-agent.ts`。静态服务组合，SDK 对外接口不作为用户操作保留。|
|选叶、回放模型和思考等级、读取最新压缩和保留区、零保留、剔除旧摘要，`session-manager.js:107–293`|移植|`session/projection.ts`、`session/manager.ts`。携带 system 快照的压缩与保留消息同路回放。|
|分支内 context_edit 替换、隐藏、最新编辑生效，`session-manager.js:238–284,1003`|移植|`session/manager.ts`，`session/projection.ts`。重试调用 `runtime/session/recovery.ts` 追加隐藏记录。任意替换由旧记录回放或内部方法承担，插件写入口已移除。|
|Shell 输出和错误、!! 排除、隐藏自定义消息、摘要转为用户消息，`messages.js:21–131`|移植|`session/convert.ts`、`session/projection.ts`。普通 custom 元数据与可送模型的 custom_message 分开。|
|分支裁剪、用户和工具图像动态屏蔽、相邻占位符去重，`sdk.js:161–190,277`|替代|`runtime/session-agent.ts`、`session/convert.ts`。沿用 opi 的 `prune/prune.ts`。|
|用户提示预处理、技能和模板、认证检查、运行中排队、图像按投递时模型处理，`agent-session.js:1701–1975`|移植|`runtime/session/workspace-session.ts`、`runtime/session/input.ts`。手动技能走 opi 的上下文消息。|
|旧 XML 技能块的生成、识别与单独呈现，`agent-session.js:63–73,1862`、`../modes/interactive/interactive-mode.js:3386`|明确删除|`runtime/session/input.ts` 仅用 opi 自定义消息加载技能。GUI 和 HTML 导出按普通用户消息展示历史文本，不改写会话文件。|
|steer/followUp、单条/全部、查看、队列事件和清空，`agent-session.js:801–825,1887–1957,2097–2117,2329–2352`|移植|`runtime/session/input.ts`、`runtime/session/workspace-session.ts`、`src/gui/host/session/execution.ts`。|
|内部用户消息、下一轮/即时/仅上下文自定义消息、工具回合后投递，`agent-session.js:866–872,1997–2096`|移植|`runtime/session/workspace-session.ts`、`runtime/session-turn.ts`，用于静态业务调用。|
|运行期 Shell 执行、流增量、取消、结果缓冲和落盘，`agent-session.js:3313–3396`|移植|`runtime/session/bash.ts`、`runtime/session/workspace-session.ts`。|
|自定义和附加指令、工作区与模型、规则去重、技能索引、上下文文件，`system-prompt.js:9–146`|替代|`system-prompt/local.ts`、`system-prompt/{service,sections}.ts`。采用 opi 的角色与工具策略，Pi 默认文案、内置文档指引和逐工具摘要列表没有照搬。|
|段落差异和删除、无变化不写、更新工具和隐藏声明、请求期指令投影，`system-prompt.js:147`、`agent-session.js:1380–1485`|移植|`runtime/session-turn.ts`、`runtime/session/loadout.ts`、`runtime/session/workspace-session.ts`、`system-prompt/current.ts`。强制覆盖仍有内部投影代码，原插件注入入口已删除。|
|每次请求重建、虚拟模型路由、重试原因、持久化路由状态、按物理窗口复核，`agent-session.js:490–558,606–641`|替代|`runtime/session/workspace-session.ts` 逐次重建请求，`runtime/session/recovery.ts` 按当前模型处理压缩和重试。虚拟模型已删除。|
|事件订阅、嵌套用量合并、消息持久化、结算后续跑、取消与等空闲，`agent-session.js:721–889,1521–1663,2124–2144`|移植|`runtime/session/workspace-session.ts`、`runtime/session-turn.ts`。|
|模型切换、思考等级夹取、持久化偏好、范围更新，`agent-session.js:2161–2328`|移植|`runtime/session/workspace-session.ts`、`thinking-level/preferences.ts`。持久化范围和保存偏好见[模型清单](models.md)。|
|重载、会话名变更、取末次助手文本，`agent-session.js:3150,3397,3738`|移植|`runtime/session/workspace-session.ts`，`runtime/open-session.ts`。|
|扩展事件、响应头/请求钩子、回合和结算前的草稿预演与提交、覆盖摘要、扩展资源和替换回调，`sdk.js:224–251`、`agent-session.js:559–605,650–720,974,1664,2807–3021,3765`|明确删除|`TASK.md` 非目标及阶段 8。用 `runtime/session/bindings.ts` 固定接入业务。|
|不分享原文时生成故障报告摘要，`agent-session.js:3715–3729`|明确删除|随在线故障提交移除。[本地诊断](gui.md#本地诊断)不调用模型生成摘要。保留常规会话压缩。|

## 压缩、恢复、保温和费用

|上游能力与位置|结论|opi 接入点及差异|
|---|---|---|
|当前上下文计量、有效用量加尾部、编辑后重算、压缩后无有效用量时返回未知，`compaction/compaction.js:65–255`、`agent-session.js:3647`|移植|`runtime/session/context-budget.ts`、`runtime/session/recovery.ts`。|
|模型级预算、切点、避免工具调用与结果拆散、旧摘要、失败回复的省略，`compaction/compaction.js:546–665`|移植|`runtime/settings.ts`、`runtime/session/compaction/prepare.ts`。|
|直接与嵌套文件跟踪、读写去重、对话序列化、工具输出截断、排除推理，`compaction/utils.js:17–146`|移植|`runtime/session/compaction/conversation.ts`。|
|初次/增量/分割回合摘要、自定义重点、合并计费、专用请求 ID、禁用缓存、重试和拒绝截断或工具调用的摘要，`compaction/compaction.js:457–545,691–747`|移植|`runtime/session/compaction/compact.ts`、`runtime/session/compaction/summary.ts`。|
|手动、阈值、溢出和可恢复截断压缩，单次恢复、取消、失败和排队续跑，`agent-session.js:2353–2806`|移植|`runtime/session/recovery.ts`。包含旧压缩前错误和已编辑回复的判定。|
|分支摘要取旧分支非公共段、按预算取最近消息、可替换指令、取消，导航时回填与打标，`compaction/branch-summarization.js:27–248`、`agent-session.js:3417–3567`|替代|`src/gui/frontend/features/sessions/entry-actions.tsx` 分开提供直接切换和总结后切换。可追加或替换总结指令，沿用独立标签操作。`src/gui/host/session/execution.ts` 调用 `runtime/session/recovery.ts`，摘要由 `runtime/session/compaction/branch.ts` 生成。删除询问开关，见[字段清单](settings.md)。|
|聊天错误分类、退避、重试次数、失败消息和工具结果省略、取消，`agent-session.js:875–949,3195–3299`|移植|`runtime/session/recovery.ts`、`runtime/settings.ts`。请求层与会话层退避分开。|
|摘要重试进度、重试后恢复原状态指示，`agent-session.js:3207`、`../modes/interactive/interactive-mode.js:3250–3270`|移植|`runtime/session/recovery.ts` 保存压缩或分支总结的重试次数、上限和重试时间。`src/gui/host/projection/snapshot.ts` 支持重连回放，`src/gui/frontend/features/sessions/use-summary-label.ts` 在顶栏和对话中显示倒计时与重试进度。取消或结束后清除。|
|保温模式、可重放性、成本决策、超时、前缀失效、关闭、单独记账，`cache-warmer.js:18–224`、`sdk.js:211–222,261–272`|移植|`runtime/cache-warmer.ts`、`runtime/open-session.ts`。扩展强制覆盖随插件删除。|
|保温实时状态、下次时间、停止原因和成本决策展示，`cache-warmer.js:230–276`、`../modes/interactive/interactive-mode.js:5872,5904–5911`|移植|`runtime/cache-warmer.ts` 在刷新、重新调度和停止时通知报告更新。`src/gui/frontend/features/reports/cache-warming.tsx` 在首次保温前即可查看策略、状态、下次时间或停止原因，有成本数据时展示预计成本和净节省。|
|全树累计、摘要、工具、保温、细分用量合并，`usage-totals.js:1–44`、`agent-session.js:3592–3646`|移植|`runtime/session/usage-totals.ts`、`stats/{usage,collector}.ts` 统计全树消息、工具结果及用量。推理、图像输出和 1 小时缓存写入按上报值展示，不重复计入总量。`src/gui/frontend/features/reports/stats-report.tsx` 提供会话 ID 和已落盘文件路径复制。|
|按实际响应模型拆分费用和 token、工具与摘要单独分组，`usage-totals.js:46–82`|移植|`stats/usage.ts` 按提供方和响应模型分组，按费用、Token 排序。工具和摘要单列，见[统计测试](../../tests/harness/stats/collector.test.ts)。|
|缓存未命中量、重复计费、空闲或切模型成因、实时提示和历史回放，`cache-stats.js:1–112`|明确删除|保留命中率、读写比和保温统计，移除旧开关迁移。|

## 定向验证

- [日常会话](../../tests/gui/host/session/daily-session.test.ts)覆盖追加和替换分支总结要求、重试状态回放、取消和失败后再压缩。
- [宿主保温](../../tests/gui/host/host.test.ts)覆盖首次保温计划、后台刷新记账和未产生用量时的停止原因。[统计报告](../../tests/gui/frontend/features/reports/reports.test.ts)区分零值和缺失的细分用量。
- [无头浏览器](../../tests/gui/frontend/features/sessions/branch-summary.e2e.ts)从会话树提交自定义总结，切换后查看全树统计和保温状态。
