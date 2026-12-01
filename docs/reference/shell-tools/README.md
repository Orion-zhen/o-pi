# Shell 工具

`bash` 和 `powershell` 在工作区所在的机器执行命令，按事件到达顺序合并 stdout 和 stderr。模型接收有界输出，必要时可读取保留日志。

## 解释器选择

`powershell` 仅在 Windows 可用，解释器由 Pi SDK 选择。依次检查 `where pwsh.exe`、`%ProgramFiles%\PowerShell\7\pwsh.exe`、`where powershell.exe`、`%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`，使用第一个找到的解释器。

启动时不探测解释器。执行命令时找不到 PowerShell 会报错，不会改用 Bash。命令执行失败也不会换解释器重试。

## 参数与配置

```json
{ "command": "git status", "workdir": "packages/app", "timeout": 30 }
```

`workdir` 相对工作区解析，也接受指向技能目录的 `skill://` 路径。省略或为空时使用工作区根目录。虚拟环境探测、相对路径和审批单元都基于该目录。

`timeout` 单位为秒，范围大于 0 且不超过 86400。省略时使用 `default_timeout_seconds`，默认 300。

默认配置见 [`shell-tools.jsonc`](../../../agent/defaults/shell-tools.jsonc)。用户覆盖为 `~/.pi/agent/configs/shell-tools.jsonc`，可用 `PI_SHELL_TOOLS_CONFIG` 指定路径。旧版的 `bash-tool.jsonc` 和 `PI_BASH_TOOL_CONFIG` 需手动改名；配置字段不变。

| 字段 | 含义 |
| --- | --- |
| `python_venv_paths` | 按顺序探测的 Python 虚拟环境 |
| `environment.inherit` | 继承当前进程环境 |
| `environment.remove_name_regex` | 删除匹配名称的继承变量 |
| `environment.expose_pi_session_file` | 暴露会话文件路径 |
| `limits.success_output_bytes` | 成功输出预算 |
| `limits.failure_output_bytes` | 失败、超时和取消输出预算 |
| `limits.live_output_bytes` | 实时输出预算 |
| `limits.max_capture_bytes` | 日志字节上限 |

## 执行环境

本地工具过滤宿主环境，并将 Pi 的 `bin` 目录加入 `PATH`。Linux 和 macOS SSH 工作区从非交互会话的 `PATH` 查找 Bash。Windows worker 按 Pi SDK 的规则查找所选解释器。模型 Shell 在远端应用宿主的环境继承与过滤配置，按远端工作目录选择虚拟环境。审批和执行使用同一份环境设置和虚拟环境路径。Windows 按大小写不敏感方式匹配变量名，其他平台区分大小写。

每次调用更新 `PI_SESSION_ID`、`PI_PROVIDER`、`PI_MODEL` 和 `PI_REASONING_LEVEL`。本地执行启用会话文件暴露且文件存在时设置 `PI_SESSION_FILE`。会话文件保存在宿主，SSH 命令环境清除该变量。缺失的可选值会清除。

这些变量只用于模型 Shell 工具。用户 `!`、`!!` 和 RPC 直接 Bash 使用 SDK 的执行流程。在 SSH 工作区，内置手动命令始终运行 Bash，继承远端 worker 的环境。

虚拟环境须包含 `pyvenv.cfg` 和可执行 Python。首个有效环境的 `bin` 或 `Scripts` 放到 PATH 首位，同时设置 `VIRTUAL_ENV`、`PIP_REQUIRE_VIRTUALENV=1` 并删除 `PYTHONHOME`。候选相对路径按工作目录解析，空数组关闭探测。

## 技能路径

已加载技能可以使用完整的静态参数：

```bash
python "skill://demo/scripts/report.py"
```

两种 Shell 都按当前分支加载的技能解析路径，真实路径必须位于技能目录内。SSH 工作区中的模型 Shell 工具和内置 `!` 命令只解析当前受信任工作区的项目技能，不会把本机技能上传或交给本机执行。

Bash 工具通过 Bash 语法树定位参数，再替换为经过 Shell 转义的路径。动态拼接或只出现在 `bash -c` 内嵌脚本中的定位符会被拒绝。路径错误在启动进程前返回退出码 126。

PowerShell 与审批共用语法树。函数、条件、循环、脚本块和 `$()` 内的命令可以使用完整静态定位符。`&` 调用和点源保留原语义，例如 `. 'skill://demo/init.ps1'`。文件重定向只接受已有的技能资源。如果实际路径含 PowerShell 通配符或其转义字符，工具拒绝重定向，避免写到另一个文件。

动态拼接、`pwsh -Command` 和 `Invoke-Expression` 的代码参数不做文本替换。只要一处定位符无法确认、资源不存在或真实路径越过技能根目录，整条命令就不会启动。

## Bash sudo 认证

本地命令默认使用宿主进程权限，SSH 命令使用远端登录用户的权限。在 macOS 和 Linux 本地工作区，TUI、WebUI 和 Desktop 支持为单条静态 `sudo <程序> <参数>` 命令提供密码。用户选择“允许一次”后，工具通过系统 `sudo -A` 执行这条命令。此类调用不记为会话授权。只有 `sudo` 索取密码时才显示密码框，密码不进入会话记录。

- TUI 关闭审批面板后按需打开密码框，输入不回显。Enter 提交，Esc 或 Ctrl+C 取消。重试时需要重新输入。
- WebUI 和 Desktop 只在批准命令的页面显示密码框，并保留审批详情。尚未索取密码时，关闭详情只会隐藏面板。取消密码输入、切换会话或断开连接会结束待处理的认证，重连不会恢复旧密码框。远程 HTTP 连接不加密密码，部署者负责访问控制和传输安全。

RPC、Windows 和 SSH 工作区不接入密码框。即使在支持密码框的界面，自动放行的命令，以及包含 sudo 选项（如 `-n`）、管道、重定向或动态展开的命令，也按原样执行。调用策略见[审批](../approval-gate/README.md)。Windows Bash 路径建议使用 `C:/path/to/file`，含空格时加引号。

## 输出

状态头示例：

```text
[exit=0 duration=0.42s output=complete]
[exit=1 duration=3.04s output=truncated full=/tmp/...log]
[timeout duration=120.02s output=truncated full=/tmp/...log]
[timeout shell_exit=7 shell_exit_after=0.1s background_output=true duration=120.02s output=complete]
```

| 状态 | 含义 |
| --- | --- |
| `complete` | 返回完整的清理后文本 |
| `compacted` | 折叠进度覆盖、连续重复行或多余空行 |
| `truncated` | 返回预算内预览 |
| `capture_truncated` | 捕获达到上限，日志本身也不完整 |

字节预算按清理后的 UTF-8 正文计算，含预览与省略标记。状态头单独保留。失败预览优先保留已捕获窗口中的错误行和上下文，其余预算用于首尾。

`details` 包含状态、退出码、耗时、输出状态、行数、字节数、日志路径和 `capture_complete`。若 shell 已退出，但后台进程持续输出直到超时，保留实际 `exit_code` 和 `shell_exit_after_seconds`，状态仍为 `timed_out`。执行中更新返回有界最近输出，结束后生成最终元数据。

Codemode 读取最多 1 MiB 的独立原始文本结果，超限保留头尾。字段见 [Codemode 结果](../codemode/README.md#结果)。

## 日志与取消

本地模型命令的日志位于 `<tmp>/o-pi/shell/<session-id>/<tool-call-id>.log`。目录请求 `0700`，文件请求 `0600`，Windows 按平台权限处理。如果会话或调用标识转成文件名后为空、`.` 或 `..`，命令仍会执行，但不创建日志。

在 SSH 工作区，模型 Shell 将日志写入远端系统临时目录下的 `opi-output-*` 文件，可用 `read` 查看。保留的文件由远端临时文件策略或用户清理。手动 `!` 命令不同：Pi 将截断输出的完整日志保存在宿主，仅供用户查看。要让模型读取完整输出，可将其重定向到远端文件，如 `!make test > test.log 2>&1`。

命令成功且模型、脚本输出均完整时删除日志。压缩、截断、非零退出、超时或取消会保留日志，模型状态头只在截断或捕获不完整时显示路径。

本地和 SSH 工作区的模型 Shell 都使用 Pi SDK 处理执行、超时和取消。主 Shell 退出后，如果后台进程不再输出，SDK 不会等它退出。需要把后台任务纳入命令的超时与取消时，在脚本中使用 `wait`。SSH 手动 `!` 由 worker 执行，逐块等待输出写入连接。日志创建或写入失败不改变命令状态和内存预览。需要保留日志时，结果用 `full_output_error` 返回失败原因，不提供日志路径。

Shell 实现位于 `src/harness/shell-tools/`。`runtime/` 管理运行环境，`output/capture.ts` 保留内存中的输出窗口，`output/log.ts` 管理磁盘日志。`output/view.ts` 和 `output/preview.ts` 清理并渲染模型预览。
