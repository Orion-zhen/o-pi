# Shell 工具

`bash` 和 `powershell` 在工作区所在的机器执行命令，按事件到达顺序合并 stdout 和 stderr。模型接收有界输出，必要时可读取保留日志。

## 解释器选择

本地 `bash` 工具和手动命令 `!`、`!!` 共用 `~/.pi/agent/configs/shell-tools.jsonc` 中的 `bash_path`。例如：

```jsonc
{
  "bash_path": "my-bash"
}
```

- 程序名按 opi 进程的 `PATH` 查找。
- 绝对路径必须指向可执行文件，Windows 上需写明 `.exe`，如 `"D:/Tools/Git/bin/bash.exe"`。
- 省略或设为 `null` 时自动探测。显式指定的程序不可用时，命令报错，不切换解释器。

`bash_path` 只接受 Bash 或兼容 Bash 的包装程序。仅在 Android 本地自动探测不到 Bash 时，opi 使用 `/system/bin/sh -c` 执行命令，审批仍按 Bash 处理。系统 `sh` 不保证支持 Bash 专有语法。

远程工作区使用远端机器上的 Bash，不使用本机的 `bash_path`。

opi 在工作区所在机器的 `PATH` 中先查找 `pwsh`，再查找 `powershell`。找到任一解释器即可启用 `powershell` 工具。执行失败时不会切换解释器重试。Windows 缓存查找成功的路径。修改 `PATH`、更改 `bash_path` 或缓存的路径失效后，相关工具会重新查找解释器。

本地和远程 `powershell` 工具默认在子进程中设置 `POWERSHELL_TELEMETRY_OPTOUT=1`，关闭 PowerShell 7 的遥测。执行环境中已有的值优先。不修改系统设置或 Bash 环境。

## 参数与配置

```json
{ "command": "git status", "workdir": "packages/app", "timeout": 30 }
```

`workdir` 相对工作区解析，也接受指向技能目录的 `skill://` 路径。省略或为空时使用工作区根目录。虚拟环境探测、相对路径和审批单元都基于该目录。

`timeout` 单位为秒，范围大于 0 且不超过 86400。省略时使用 `default_timeout_seconds`，默认 300。

默认配置见 [`shell-tools.jsonc`](../../../../configs/defaults/shell-tools.jsonc)。用户覆盖为 `~/.pi/agent/configs/shell-tools.jsonc`。

| 字段 | 含义 |
| --- | --- |
| `bash_path` | 本地 Bash 可执行文件的名称或绝对路径 |
| `python_venv_paths` | 按顺序探测的 Python 虚拟环境 |
| `environment.inherit` | 继承当前进程环境 |
| `environment.remove_name_regex` | 删除匹配名称的继承变量 |
| `environment.expose_pi_session_file` | 暴露会话文件路径 |
| `limits.success_output_bytes` | 成功输出预算 |
| `limits.failure_output_bytes` | 失败、超时和取消输出预算 |
| `limits.live_output_bytes` | 实时输出预算 |
| `limits.max_capture_bytes` | 日志字节上限 |

## 执行环境

本地工具过滤宿主环境，并将 Pi 的 `bin` 目录加入 `PATH`。Linux 和 macOS SSH 工作区从非交互会话的 `PATH` 查找 Bash。Windows worker 按相同规则查找所选解释器。模型 Shell 在远端应用宿主的环境继承与过滤配置，按远端工作目录选择虚拟环境。审批和执行使用同一份环境设置和虚拟环境路径。Windows 按大小写不敏感方式匹配变量名，其他平台区分大小写。

每次调用更新 `PI_SESSION_ID`、`PI_PROVIDER`、`PI_MODEL` 和 `PI_REASONING_LEVEL`。本地执行启用会话文件暴露且文件存在时设置 `PI_SESSION_FILE`。会话文件保存在宿主，远端命令环境清除该变量。缺失的可选值会清除。

这些会话变量和环境过滤规则只用于模型 Shell 工具。手动命令继承执行端的用户环境，与模型工具按相同规则激活虚拟环境。手动命令不经过模型工具审批，输出连续显示。

虚拟环境须包含 `pyvenv.cfg` 和可执行 Python。首个有效环境的 `bin` 或 `Scripts` 放到 PATH 首位，同时设置 `VIRTUAL_ENV`、`PIP_REQUIRE_VIRTUALENV=1` 并删除 `PYTHONHOME`。候选相对路径按工作目录解析，空数组关闭探测。

## Desktop 系统代理

启用环境继承时，Desktop 在每次准备本地 `bash` 或 `powershell` 工具调用时，按系统代理设置补充 `HTTP_PROXY` 和 `HTTPS_PROXY`。代理变更从下次调用生效，不影响已准备或运行中的命令。

- 保留已有的代理变量，无论变量名是大写还是小写。已有 `ALL_PROXY` 时不再补充协议代理。
- 新增代理时，`NO_PROXY` 默认为 `localhost,127.0.0.1,::1`。可用 `NO_PROXY` 指定其他直连地址。
- 非 Windows 平台同时设置大写和小写变量。`environment.remove_name_regex` 命中任一写法时，两种写法都不补充。
- 系统代理解析失败时，命令不会启动。

Shell 启动前无法确定命令的目标地址。Desktop 分别查询 `http://example.com/` 和 `https://example.com/` 的代理路由，不向这两个地址发送请求。固定环境变量无法完整表达 PAC 分流和系统绕过规则。命令是否使用代理取决于程序对环境变量的支持。

## 技能路径

已加载技能可以使用完整的静态参数：

```bash
python "skill://demo/scripts/report.py"
```

两种 Shell 都按当前分支加载的技能解析路径，真实路径必须位于技能目录内。远程工作区中的模型 Shell 工具和内置 `!` 命令只解析当前受信任工作区的项目技能，不会把本机技能上传或交给本机执行。

Bash 工具通过 Bash 语法树定位参数，再替换为经过 Shell 转义的路径。动态拼接或只出现在 `bash -c` 内嵌脚本中的定位符会被拒绝。路径错误在启动进程前返回退出码 126。

PowerShell 与审批共用语法树。函数、条件、循环、脚本块和 `$()` 内的命令可以使用完整静态定位符。`&` 调用和点源保留原语义，例如 `. 'skill://demo/init.ps1'`。文件重定向只接受已有的技能资源。如果实际路径含 PowerShell 通配符或其转义字符，工具拒绝重定向，避免写到另一个文件。

动态拼接、`pwsh -Command` 和 `Invoke-Expression` 的代码参数不做文本替换。只要一处定位符无法确认、资源不存在或真实路径越过技能根目录，整条命令就不会启动。

## Bash sudo 认证

本地命令默认使用宿主进程权限，SSH 命令使用远端登录用户的权限。在 macOS 和 Linux 本地工作区，Web、Desktop 和 TUI 支持为单条静态 `sudo <程序> <参数>` 命令提供密码。用户选择“允许一次”后，工具通过系统 `sudo -A` 执行这条命令。此类调用不记为会话授权。只有 `sudo` 索取密码时才显示密码框，密码不进入会话记录。

GUI 只在批准命令的页面显示密码框，并保留审批详情。尚未索取密码时，关闭详情只会隐藏面板。取消密码输入、切换会话或断开连接会结束待处理的认证，重连不会恢复旧密码框。远程 HTTP 连接不加密密码，部署者负责访问控制和传输安全。

Windows 和远程工作区不接入密码框。即使在支持密码框的界面，自动放行的命令，以及包含 sudo 选项（如 `-n`）、管道、重定向或动态展开的命令，也按原样执行。调用策略见[审批](approval.md)。Windows Bash 路径建议使用 `C:/path/to/file`，含空格时加引号。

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

Codemode 读取最多 1 MiB 的独立原始文本结果，超限保留头尾。字段见 [Codemode 结果](codemode.md#结果)。

## 日志与取消

本地模型命令的日志位于 `<tmp>/o-pi/shell/<session-id>/<tool-call-id>.log`。目录请求 `0700`，文件请求 `0600`，Windows 按平台权限处理。如果会话或调用标识转成文件名后为空、`.` 或 `..`，命令仍会执行，但不创建日志。

在远程工作区，模型 Shell 将日志写入远端系统临时目录下的 `opi-output-*` 文件，可用 `read` 查看。保留的文件由远端临时文件策略或用户清理。手动 `!` 命令不同：宿主将截断输出的完整日志保存在宿主，仅供用户查看。要让模型读取完整输出，可将其重定向到远端文件，如 `!make test > test.log 2>&1`。

命令成功且模型、脚本输出均完整时删除日志。压缩、截断、非零退出、超时或取消会保留日志，模型状态头只在截断或捕获不完整时显示路径。

本地和远程工作区的模型 Shell 都由 opi 处理执行、超时和取消。主 Shell 退出后，如果后台进程不再输出，执行器不会等它退出。需要把后台任务纳入命令的超时与取消时，在脚本中使用 `wait`。远端手动 `!` 由 worker 执行，逐块等待输出写入连接。日志创建或写入失败不改变命令状态和内存预览。需要保留日志时，结果用 `full_output_error` 返回失败原因，不提供日志路径。

Shell 实现位于 `src/harness/tools/shell/`。`runtime/` 管理运行环境，`output/capture.ts` 保留内存中的输出窗口，`output/log.ts` 管理磁盘日志。`output/view.ts` 和 `output/preview.ts` 清理并渲染模型预览。
