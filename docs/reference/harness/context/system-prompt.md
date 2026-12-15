# 系统提示词

系统提示词表达角色、运行环境和长期工具规则。参数约束交给 schema，当次恢复步骤放在工具结果中。

## 系统提示词组成

系统提示词以角色开头，随后是 `cwd` 段，包含日期、操作系统和工作目录。其他段落按资源和工具选择生成，空段落省略。

| 内容 | 段落与来源 |
| --- | --- |
| 角色 | `role` 为默认角色，`SYSTEM.md` 通过 `custom_prompt` 替换默认角色。使用预设的子代理有独立的 `subagent_role` |
| 工具 | `tool_policy` 汇总长期规则，`mcp_servers` 或 `codemode` 提供[工具发现](../tools/codemode.md#工具发现)信息 |
| 技能 | `skill_policy` 和 `skills` 提供加载规则与[技能索引](skills.md)，索引只列名称和描述，正文按需加载 |
| 子代理 | `subagent_policy` 定义协作规则，`subagents` 列出[预设](../tools/subagent.md)的名称和描述 |
| 追加指令 | 主会话和通用子代理将 `APPEND_SYSTEM.md` 写入 `append_system_prompt` |
| 项目规则 | `AGENTS.md` 等指令文件写入 `project_context` |

[子代理预设](../tools/subagent.md#定义)设为 `project-context: false` 时跳过整个 `project_context` 段。否则，项目规则先读取个人指令，再从文件系统根目录逐级读取到工作目录。同一文件通过软链接出现在多处时，只保留首次读取的路径。宿主和远程工作区分别按实际路径去重，Windows 上忽略路径大小写。

opi 将命名段落和工具声明写入分支的 `system` 消息，后续只追加变化。支持中途更新的模型接收增量，其他模型使用合并后的有效指令和工具集。

会话按[当前分支的历史](../session.md#请求与历史回放)回放上下文编辑，包括[工具裁剪](prune.md)。GUI 保留原始消息。

GUI 点击“会话操作 → 系统提示词”，TUI 输入 `/system`。运行中读取实际请求投影，空闲时读取分支中已持久化的指令，首次输入前预览合成结果。

## 工具字段

| 字段 | 用途 |
| --- | --- |
| `name` | 工具调用名 |
| `label` | 界面短标签 |
| `description` | 模型可见能力说明 |
| `parameters` | 参数 schema |
| `exposure` | 工具的发现和调用方式 |
| `outputSchema` | 结构化结果的字段约束 |
| `promptGuidelines` | 工具贡献的长期使用规则 |
| `execute` | 执行逻辑，返回模型内容与宿主数据 |

已启用且对模型可见的工具，其 `promptGuidelines` 进入 `tool_policy`。`subagent` 启用且可见时，系统提示词单独加入 `subagent_policy`，无需命名预设。工具能力和参数由原生声明提供。opi 按当前工具选择与暴露方式生成脚本目录，见 [Codemode](../tools/codemode.md)。

## 写法

- 一句话表达一个动作或条件。
- 名称、能力和参数各写在对应字段。
- 共享规则只保留一处。
- 长期规则写工具选择与执行边界。
- 分页、截断和失败恢复写在对应工具结果中。
- 使用类型、枚举、范围和互斥结构表达可校验约束。
- 模型可见的自生成标签使用紧凑 ASCII，原始内容保留 Unicode。

## 来源

[`service.ts`](../../../../src/harness/context/system-prompt/service.ts) 合成提示词，[`sections.ts`](../../../../src/harness/context/system-prompt/sections.ts) 计算段落变化，[`current.ts`](../../../../src/harness/context/system-prompt/current.ts) 读取当前提示词。用于展开用户输入的命令模板见[提示词模板](templates.md)。
