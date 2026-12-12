# 技能

`skill` 工具按名称加载技能，`/skill:<name>` 手动加载，`/skill` 查看当前分支的加载记录。加载后的资源通过 `skill://` 访问。

## 发现

用户技能来自本机的 `~/.pi/agent/skills` 和 `~/.agents/skills`。信任项目后，opi 还会从工作目录向上查找项目技能，直到最近的 Git 根目录。本机同名技能沿用 Pi 的发现结果，保留最先发现的条目。SSH 会话中，受信任的远端项目技能优先于同名的本机技能。

- **本地项目**：从当前目录的 `.pi/skills`、祖先目录的 `.pi/skills` 和 `.agents/skills` 发现技能。非 Git 工作区查到文件系统根。扫描沿用 Pi 的递归、忽略和 `SKILL.md` 解析规则。
- **SSH 项目**：在远端每层依次查找 `.pi/skills` 和 `.agents/skills`。非 Git 工作区只查工作目录。扫描跳过符号链接，遵循技能目录内的 `.gitignore`、`.ignore` 和 `.fdignore`。一次请求只返回技能头部，加载时才读取正文。

在输入建议中悬停技能命令，或打开 `/help`，可查看生效文件的来源和路径。多个文件声明同一名称时，通知列出生效和忽略的文件。`/reload` 刷新索引和通知。

`~/.pi/agent/configs/resources.jsonc` 中的 `enable_skill_commands` 默认为 `true`。设为 `false` 后，补全列表和命令帮助隐藏 `/skill:<name>`。手动输入仍可加载技能，`/skill`、模型索引和模型调用不受影响。受信任的本地项目可在 `.pi/configs/resources.jsonc` 覆盖全局值。

## SKILL.md

```markdown
---
name: review
description: 审查代码改动。当用户要求代码审查时使用。
disable-model-invocation: false
---
检查改动中的逻辑错误和边界条件，按影响程度报告问题。
```

| 字段 | 行为 |
| --- | --- |
| `name` | 可省略并使用父目录名，建议显式填写。1–64 个小写字母、数字和连字符 |
| `description` | 必填，非空，最多 1024 字符，用于索引 |
| `disable-model-invocation` | 严格布尔 true 禁止模型发现和加载，手动加载仍可用 |
| `license`、`compatibility`、`metadata`、`allowed-tools` | 标准元数据，当前不作为权限或运行控制 |

名称不得以连字符开头或结尾，也不得包含连续连字符。实际加载会重新校验名称、描述及发现名称的一致性。

加载时移除全部前置元数据，将 Markdown 正文交给模型。影响执行的环境要求应写入正文。

## 加载与分支

系统提示词只列可由模型调用的技能名称和描述。工具参数为 `skill({ name: string })`。

首次加载返回：

```xml
<invoked_skill root="skill://review"/>

技能正文
```

每个披露的版本写入宿主可见的分支记录，保存内容哈希、文件路径、技能根目录、作用域和加载来源。远端项目技能还记录所属工作区。模型加载必须记录工具调用 ID，恢复分支时会忽略缺少该 ID 的模型记录。

资源授权取当前分支中每个名称的最新记录。正文去重按来源判断：

- 模型加载：对应工具事务仍在有效上下文中时省略重复正文。
- 手动加载：当前分支记录仍是同一版本时省略重复正文。

压缩或 prune 移除工具事务后，模型再次加载会重新取得正文，已有分支授权仍按加载记录恢复。切换分支后以目标分支记录为准，新会话重新加载。

手动加载以不触发推理的消息写入上下文。技能正文完整读取。

`/skill:<name> 任务指令` 先加载技能，再将任务指令作为用户请求继续处理。技能名与任务之间的全部空白会被移除，加载失败则停止。自动标题只使用任务指令，不包含技能正文。

## 资源路径

```text
skill://review
skill://review/references/checklist.md
```

已加载技能的根和后代可供六个文件工具访问。write 和 edit 可以修改技能。默认策略不因 `skill://` 路径要求确认。需要确认时，可为这两个工具配置匹配 `skill://**` 的路径事实，见[审批规则](../approval-gate/rules.md#路径规则)。

`skill://review` 和 `skill://review/` 指向同一技能根，工具统一显示为 `skill://review`。只有根目录可带一个尾斜杠。解析时仍拒绝空路径段、`..`、百分号编码和越界符号链接。

也可通过普通文件路径创建、读取和修改技能，无需先加载，仍受通用文件策略和审批约束。

技能文件保留逻辑路径与版本观测，后续 edit 仍需满足版本校验。

文件工具按当前分支的加载记录读写技能原件。对技能路径记住的审批许可只适用于当时的工作区和技能目录。`find`、`grep` 可以同时搜索同一文件系统上的工作区路径和技能路径。未加载的技能只产生对应范围的错误。若有效范围跨文件系统，例如宿主个人技能和 SSH 工作区，则须分开调用。

Bash 和 PowerShell 可将完整静态参数解析为真实路径：

```bash
python "skill://review/scripts/check.py"
```

动态拼接或交给解释器再次解析的代码字符串中的定位符会被拒绝。PowerShell 支持在函数和脚本块里的命令中使用静态路径，详见 [Shell 工具](../shell-tools/README.md#技能路径)。命令输出可能包含真实路径。

`src/harness/context/skills/state.ts` 从当前分支恢复授权。文件工具将 `skill://` 挂载到技能所属的文件系统。Shell 由 `src/harness/tools/shell/skill-resource.ts` 解析当前文件系统上已存在的资源。
