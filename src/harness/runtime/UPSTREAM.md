# 会话运行时的源码来源

以下模块取自 [Pi 1.9.1](https://github.com/earendil-works/pi/tree/85d8aa1104042064da11f68c1f77cbd931dbb769/packages/coding-agent/src)，提交为 `85d8aa1104042064da11f68c1f77cbd931dbb769`。上游路径相对 `packages/coding-agent/src/`，本地路径相对仓库根目录。

| 上游 | 本地 |
| --- | --- |
| `core/session-manager.ts`、`core/messages.ts`、`core/session-export.ts`、`config.ts`、`utils/paths.ts` | `src/harness/session/history/`、`src/harness/context/convert.ts`、`src/harness/platform/storage/agent-paths.ts` |
| `extensions/codemode/`、`../docs/codemode.md` | `src/harness/tools/codemode/`、`src/harness/tools/discovery/codemode.ts`、`src/harness/platform/text/truncate.ts`、`docs/reference/codemode/scripts.md` |
| `core/agent-session.ts`、`core/settings-schema.ts` | `src/harness/session/{workspace-session,recovery,events,options}.ts`、`src/harness/session/settings/file.ts` |
| `core/compaction/{compaction,branch-summarization,utils}.ts` | `src/harness/context/compaction/`、`src/harness/context/budget.ts` |
| `core/model-{config,runtime,resolver}.ts` | `src/harness/models/`、`src/harness/workspace/config/resolve-value.ts` |
| `core/bash-executor.ts`、`core/tools/truncate.ts`、`utils/{ansi,shell}.ts` | `src/harness/tools/shell/user-bash.ts`，ANSI 处理另保留 Sindre Sorhus 的 MIT 许可 |
| `core/export-html/`、`modes/interactive/theme/`、`extensions/codemode/renderer.ts` | `src/harness/session/history/html.ts`、`assets/export-html/` |

压缩和分支摘要读取 opi 会话投影，使用当前会话的模型请求和重试策略。导出文件在浏览器中直接展示工具结果，模板依赖的许可保存在 `assets/export-html/vendor/`。上游许可如下。

MIT License

Copyright (c) 2026 Earendil Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
