# edit

对一个现有 UTF-8 文件执行精确替换。当前会话须已读取该文件，或成功写入过该文件。

## 参数

```json
{
  "path": "src/main.ts",
  "edits": [{ "old": "runOld();", "new": "runNew();" }]
}
```

edits 非空，old 非空且唯一。设置 replace_all 为 true 时替换全部匹配。

所有替换匹配同一份原文，范围不得重叠。需要依赖前一步结果的修改应合并成一次替换。

匹配 `old` 时，LF 和 CRLF 等价，其他字符必须完全一致。唯一性检查和 `replace_all` 也遵循这条规则。

`new` 按顺序沿用匹配范围内的换行符，多出的换行沿用最后一种。范围内没有换行时，使用当前行或上一行的换行符。文件没有换行符时保留 `new` 的写法。替换范围外的内容保持不变。

## 版本

`read` 成功后才记录文件版本，`write` 和 `edit` 在提交时更新版本。读取期间若同一会话提交了修改，读取仍返回原快照，但保留已提交的版本。

重载资源会保存并恢复观测记录。当前会话的 Bash 可采纳命令期间已观察文件的变化。

edit 进入规范目标队列后读取快照，再检查版本和替换。命令开始前已过期的观测不会由 Bash 更新。

| 错误码 | 处理 |
| --- | --- |
| READ_REQUIRED | 先读取 |
| STALE_READ | 重新读取外部修改后的内容 |
| OLD_TEXT_NOT_UNIQUE | 补充唯一上下文或使用返回候选 |
| OLD_TEXT_NOT_FOUND | 检查原文和替换依赖 |
| EDIT_VALIDATION_FAILED | 修正全部验证错误 |

## 验证与候选

工具检查全部替换，所有验证通过后才写入。多项验证失败时，`EDIT_VALIDATION_FAILED` 逐条列出全部错误和对应候选。

- 重复匹配提供最短唯一 old/new 上下文。
- 缺失匹配先检查是否依赖前序替换。
- 只有在原文中精确匹配一次的格式等价候选才能直接用于重试。找不到唯一候选时，工具尝试用邻近片段提示位置。

缩进、行尾空白和连续空白的差异只用于生成候选，不会自动替换。

```text
edits[0].old matched multiple locations.
line 10 old="..." new="..."
line 24 old="..." new="..."
next: Retry with one old/new pair, or use replace_all for every occurrence.
```

候选不足以确认目标时重新读取。

## 提交与结果

队列重新检查受阻路径、符号链接和父目录身份。原文件与新内容均受 edit_max_file_bytes 限制。提交前取消终止写入。

```xml
<edit path="src/main.ts" replacements="2" first_changed_line="81"/>
```

差异保存在 details，界面展开时展示。只读预览使用同一验证逻辑，实际执行仍重新检查快照。

修改后可返回 LSP 诊断。新增错误优先，原有错误标记 existing，未知基线标记 causality uncertain，警告按修改范围内新增情况筛选。可用时附加单文件 quickfix 标题。

当前文件和关联文件中符合条件的诊断全部列出。诊断失败或超时不影响修改成功状态。

公共提交与输出规则见[工具契约](contracts.md)，诊断机制见 [LSP](../../workspace/lsp.md#修改后诊断)。
