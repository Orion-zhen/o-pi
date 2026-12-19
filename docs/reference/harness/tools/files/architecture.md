# 文件工具架构

## 依赖

```text
会话工具与前端呈现
  -> 工具适配器
  -> read/write/edit/find/grep
  -> WorkspaceFileSystem
  -> 命名空间、访问策略与文件系统服务
  -> Node I/O
```

文件工具通过 `WorkspaceFileSystem` 访问工作区。文件系统层负责路径、权限、可见性、快照与修改，工具负责参数、算法和结果。

| 路径 | 职责 |
| --- | --- |
| `src/harness/tools/files/register.ts` | 注册工具、绑定遥测和管理资源 |
| `src/harness/tools/files/schema.ts` | 定义工具参数，供注册和调用类型推导使用 |
| `src/harness/tools/files/*/types.ts` | 成功结果的结构定义，同时用于 TypeScript 类型推导和远端响应解码校验 |
| `src/harness/tools/files/workspace/` | 会话路由、LSP 与技能适配 |
| `src/harness/tools/files/output/` | 生成模型可见的内容和结构化输出 |
| `src/harness/tools/files/runtime/` | 主机、版本观测与 Bash 变更作用域 |
| `src/harness/workspace/filesystem/contracts/` | 路径引用和能力契约 |
| `src/harness/workspace/filesystem/kernel/` | 命名空间、身份和访问策略 |
| `src/harness/workspace/filesystem/services/` | 元数据、内容、可见性、发现和修改 |
| `src/harness/workspace/filesystem/platform/node/` | I/O 和修改队列 |
| `src/harness/platform/workers/` | 工作线程生命周期 |

## 调用

1. 工作区入口检查取消信号，按当前会话分支解析路径和技能挂载。
2. 宿主[加载文件工具配置](../../../../../src/harness/tools/files/workspace/bind.ts)。操作远端项目时，worker 提供项目配置，宿主将其与随包默认值和用户配置合并，不要求项目信任。访问宿主的个人技能时不应用远端项目配置。
3. 文件所在端点用本次配置打开文件系统，绑定路径、策略和取消信号。
4. 本机和 worker 执行相同的工具命令，并在调用结束后释放租约。远程工作区按工具调用传输结果，不逐项发起文件系统请求。
5. 宿主在解码远端响应时校验完整的成功或失败结果。
6. 宿主从结果生成 `content`、`details` 和结构化输出。`grep` 使用最终正文和当前模型计算 `approx_tokens`。

路径引用由命名空间通过对象身份管理。原生路径只在适配边界读取，其他命名空间的引用会被拒绝。

`FileSystemRuntime` 直接持有共享可见性服务、修改队列和关闭信号。每次 `open()` 创建调用级服务与取消控制器，租约释放时取消该调用。运行时关闭时，通过租约信号取消全部调用及等待中的写入，并释放可见性状态。

## 工具端口

- `read` 按文件类型选择文本、图片或 PDF 处理，缺失路径建议由自身排名。`read` 和 `webfetch` 通过 `withPdf` 读页。文档绑定本次调用的取消信号，回调结束后释放。
- `write` 和 `edit` 在 `workspace/adapters/mutation.ts` 共用写入、预览和 LSP 诊断流程。`edit/command.ts` 校验观测版本并生成替换内容。`shared/display-diff.ts` 生成预览和最终结果中的差异。
- `grep` 使用绑定范围与快照的代码分析端口。
- `find` 在路径发现结果上执行本地 fzf 排名。

LSP 通过受控快照加载器取得正文。`read/structure.ts` 决定包围符号与大纲展示，`grep/analysis/symbol-analysis.ts` 接纳逐文件结果并决定回退。

## 资源装配

每次装配会话时创建文件工具端点。每个端点只服务一个会话，独享一份文件版本观测和 grep 缓存。远程工作区在首次请求时打开 worker 文件服务，宿主个人技能使用独立的本地端点。重载时按端点保存和恢复观测。

主工作区拥有 LSP、批次协调器和 Shell 变更窗口。远程会话中的宿主技能端点不使用项目 LSP。语言服务器、语法解析资源、图片和 PDF 按需加载。

`find` 为无状态函数。`grep` 持有正文缓存、语法缓存和工作线程。语言和 WASM 路径由 `src/harness/platform/syntax-tree/grammars.ts` 统一提供。

## 版本与修改

稳定读取在打开和读取后检查文件身份。`ObservationStore` 按规范路径记录原始字节版本。读取在取快照前领取序号，修改在提交时领取序号，避免晚完成的读取覆盖较新的版本。

修改按规范路径排队。首次解析确定队列键，取得锁后重新解析并检查访问策略。若符号链接在排队期间改指其他目标，释放当前锁，按新目标重新排队。快照、`edit` 的观测校验、LSP 诊断和提交使用同一个锁内目标。提交前再次校验目标路径、文件版本和父目录身份。提交前取消终止写入，提交后诊断失败保留修改成功结果。

`mutations.run()` 返回提交回执和准备结果，返回即表示成功。准备和提交失败通过异常退出，文件工具边界仅转换已知领域错误，模型输出沿用原协议。查询保留 `FsResult`，用于搜索中的局部失败处理。

批次协调器在所有修改都已提交、失败或跳过后，按文件合并诊断，再按提交顺序分发结果。端点在每次调用执行结束时删除批次索引。收到有效的远端结果后，即使工具报告失败，宿主也不再发送 `ended`。未执行或请求异常的调用由工具结束事件补发 `ended`，避免同批修改一直等待。

当前会话执行 Bash 时，文件工具在命令前后稳定读取已观察文件。开始时版本仍一致的文件可以采纳命令期间的变化。作用域按调用时间归因，无法区分同期其他进程的写入。

## 代码分析

`workspace/code-index/parser.ts` 按文件解析语法。各语言提取器在同一次遍历中识别声明和调用点，调用点归属于最内层的函数。语法错误范围只在文件索引中保存一份。

`workspace/code-index/units/structure.ts` 按声明锚点匹配 LSP 符号与语法单元。只有匹配唯一且范围相容时才合并。合并后优先使用 LSP 文档符号的范围，平面符号的位置不覆盖语法范围。语法缓存只保存正文快照的结构，调用等级、导航和关系状态只写入本次查询的结果。`SourceIndex` 统一转换 UTF-16 与 UTF-8 坐标。解析与 AST 分析共用固定截止时间，解析器和语法树在结束时释放。

## 关闭

会话释放时关闭批次协调器和 Bash 变更作用域，释放 grep，再关闭主机与文件系统。主机关闭后拒绝新调用和未完成的打开操作。本机工作区在重载时关闭 LSP。退出时，非共享 LSP 随工作区关闭。远端 LSP 随 worker 的文件服务关闭。
