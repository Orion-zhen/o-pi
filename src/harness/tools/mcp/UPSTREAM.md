# MCP 与工具搜索的源码来源

以下模块取自 [Pi 1.9.1](https://github.com/earendil-works/pi/tree/85d8aa1104042064da11f68c1f77cbd931dbb769/packages/coding-agent/src)，提交为 `85d8aa1104042064da11f68c1f77cbd931dbb769`。上游路径相对 `packages/coding-agent/src/`，本地路径相对 `src/harness/`。

| 上游 | 本地 |
| --- | --- |
| `core/mcp-servers.ts`、`extensions/mcp/config.ts` | `tools/mcp/{types,validate,config}.ts` |
| `extensions/mcp/{runtime,oauth,log}.ts`、`core/auth-storage.ts` 的文件锁逻辑 | `tools/mcp/client/{connection,transport,oauth,log,credential-file}.ts` |
| `extensions/mcp/{index,tools,resources}.ts` | `tools/mcp/{session,command,server}.ts`、`tools/mcp/catalog/{tools,definition,resources}.ts`、`../../assets/export-html/template.js` |
| `extensions/tool-search/{index,tool}.ts`、`core/agent-session.ts` 的工具恢复逻辑 | `tools/discovery/{search,search-tool}.ts`、`session/tools/{loadout,selection}.ts` |

opi 按会话直接绑定服务连接、工具目录和 GUI 交互。协议与认证使用独立的 `pi-mcp`，搜索排名使用 `pi-codemode`。原始许可如下。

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
