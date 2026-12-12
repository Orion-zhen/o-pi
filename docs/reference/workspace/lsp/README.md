# LSP

LSP 为 `read`、`grep`、`write` 和 `edit` 提供内部增强。文件工具按需启动或连接语言服务器。

[远程工作区](../remote.md)使用宿主的用户配置。与本地一样，项目可通过工作区的 `.pi/configs/lsp.jsonc` 覆盖服务器和语言路由。`command` 在远端执行，`tcp` 从远端连接，因此 `localhost` 指远端主机。语言服务器不可用时，文件工具仍可读写和搜索，不会改用宿主的服务器。

## 命令

| 命令 | 行为 |
| --- | --- |
| `/lsp`、`/lsp status` | 配置路径、服务器状态和最后错误 |
| `/lsp reload` | 关闭连接、清空诊断，后续调用重新连接 |
| `/lsp diagnostics [path]` | 显示工作区或指定文件的已知诊断 |

GUI“设置 → 文件处理 → LSP 服务器”检查已保存配置中的命令是否位于 PATH，打开页面不会启动服务器。

## 工具增强

| 工具 | 增强 |
| --- | --- |
| read | 局部读取的包围符号、截断后的剩余大纲 |
| grep | 符号结构、引用、调用关系与定义导航 |
| write、edit | 修改后的诊断和可用修复提示 |

有效 LSP 范围优先，Tree-sitter 补充缺失结构。服务器或单项能力不可用时，保留基础文件操作与其他可用结果。

读取大纲预算由[文件工具配置](../../tools/files/configuration.md#limits)中的 `limits.read_outline_symbols` 控制。关系与诊断的完整行为见[协议与增强](protocol.md)。

## 专题

- [配置](configuration.md)：服务器、语言选择器、合并和参数。
- [协议与增强](protocol.md)：同步、诊断、分析与连接生命周期。

实现位于 `src/harness/workspace/lsp/`，文件工具适配位于 `src/harness/tools/files/workspace/mutation/lsp.ts`。
