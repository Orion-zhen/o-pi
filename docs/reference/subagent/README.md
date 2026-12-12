# 子代理

子代理在独立进程中执行任务，不继承主会话历史。`subagent` 工具默认关闭，Vanilla 预设也不启用它。启用工具后，模型可以委派任务。任务需要对话中的信息时，在任务描述里提供。

## 定义

子代理预设只从 `~/.pi/agent/agents/*.md` 加载。

```markdown
---
name: scout
description: 查找实现位置和依赖关系
tools: read, grep, find, ls
---
定位相关文件、符号和调用关系，返回可核查的结果。
```

| 字段 | 含义 |
| --- | --- |
| `name`、`description` | 必填，主代理可见 |
| `model` | 子代理使用的模型 |
| `tools` | 必填，工具名用逗号分隔。写 `tools:` 表示不启用任何工具 |

主代理只接收名称和描述索引。指定预设时，定义正文作为子代理的系统角色指令。模型按定义中的 `model`、`default_model`、主会话模型的顺序选择。工具取该代理的配置与已注册工具的交集。交集为空时，子代理不启用任何工具，仍可执行纯文本任务。预设不能包含 `subagent`。

## 调用

省略 `profile` 即可委派给通用子代理，无需配置预设。子代理像在任务目录新开的会话一样加载用户和项目指令。通用子代理使用委派时当前会话已启用的工具，排除 `subagent`。排除后没有工具时，子代理仍可执行纯文本任务。子代理设置 `default_model` 留空时，使用委派时主会话的当前模型。仅在聊天中提出的约束需写入 `task`。

```ts
subagent({ task: "列出认证入口，只返回文件和行号" })
subagent({ task: "定位认证入口", profile: "scout", cwd: "src" })
```

`cwd` 是工作区内的相对目录，默认为工作区根目录。每次调用只委派一个 `task` 并返回该任务的结果。多个独立任务可并行调用 `subagent`。

`/agents` 展示预设的模型和实际可用工具。无可用工具时显示 `tools: (none)`。无效预设会跳过，并在此列出文件路径和原因。

## 配置

默认文件见 [`subagent.jsonc`](../../../agent/defaults/subagent.jsonc)，用户文件为 `~/.pi/agent/configs/subagent.jsonc`。

用户可通过 `default_thinking_level` 设置通用子代理和命名预设的默认思考等级。取值为 `off`、`minimal`、`low`、`medium`、`high`、`xhigh` 或 `max`。默认为 `null`，使用委派时主会话的当前思考等级。显式模型引用可附加思考等级，如 `provider/model:high`，优先于子代理默认值。完整模型 ID 匹配优先。

`max_concurrency` 限制同一会话同时运行的子代理数，取值 1–128，默认为 8。超出上限的任务排队，不占用其他会话的名额。`timeout_seconds` 从子进程启动时计算，默认 1800 秒（30 分钟）。

执行、取消和输出见[执行机制](execution.md)。
