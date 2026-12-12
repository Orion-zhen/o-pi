# 工具参数修复

工具的 `prepareArguments()` 在 `pi-agent-core` 规范化和校验参数之前运行。参数已经符合 schema 时，修复层直接返回原值。例如 `read({ path: "@a.ts" })` 会保留文件名开头的 `@`，而单字符串 `read("@a.ts")` 会修复为 `{ path: "a.ts" }`。

## 修复规则

- `ls`、`read`、`find`、`grep`、`websearch`、`webfetch` 和 shell 工具可将单字符串放入各自的 `path`、`query`、`url` 或 `command` 字段。
- `edit.edits` 和 `subagent.tasks` 接受 JSON 数组字符串，也可将单个对象转成一项数组。
- `write` 将 `text` 或 `contents` 迁移到 `content`。`edit` 将根字段或 `edits` 元素中的 `oldText`、`newText` 迁移到 `old`、`new`。没有 `edits` 且根字段 `old`、`new` 均为字符串时，将两者组装成一项替换。已有正式字段优先，正文和替换文本保持原值。
- 只有进入修复流程时才移除文件工具路径或 `subagent.tasks[].cwd` 开头的一个 `@`。单独的 `@` 保持不变。
- 对禁止额外字段的对象，修复层递归清除未知字段。某个对象缺少必填字段时，保留该对象及其子项的未知字段，由代理循环校验。

### 搜索路径

`find` 和 `grep` 先尝试将 `path` 解析为 JSON 数组。如果它仍是字符串，再按逗号、空白或换行拆分。单引号和双引号保护路径内的分隔符。引号内的反斜杠只能转义当前引号或另一个反斜杠。

拆分最多接受 32 项，在去重前计数。逗号产生空项、路径为空、引号未闭合或超限时，保留整个字符串交给代理循环。**放弃拆分不等于拒绝调用**：例如代理循环可以把 `"a,,b"` 规范化为 `["a,,b"]`。成功拆分后去除路径前缀并按首次出现的顺序去重。

## 注册与遥测

`src/harness/bindings/register-tool.ts` 为工具绑定修复规则和遥测。默认采样为 `constrainedSampling: { type: "json_schema", strict: "prefer" }`，工具可覆盖。修复预检查使用 `pi-schema` 的 `compile().check()`，不转换类型。数值转换、可选字段的 `null` 清理和最终校验由代理循环处理。

`accepted` 表示修复层未改写参数，`repaired` 表示执行了修复。两者都不表示参数已通过代理循环校验。遥测报告修复操作。拆分搜索路径字符串时，还记录引号外实际使用的分隔符和去除前缀、去重后的路径数。例如 `"src src"` 记为 `scalar_to_array`，`"@src src"` 记为 `split_path_list`，因为去前缀前有两个不同路径。两者的分隔符都是空白，最终路径数都是 1。修复层不将原始参数落盘，遥测失败不阻断工具调用。
