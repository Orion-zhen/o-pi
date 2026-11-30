# 通过 SSH 操作远端项目

在本机运行 `opi`，直接编辑和测试 Linux、macOS 或 Windows 主机上的项目。本机无需克隆项目，远端只需安装 `opi-remote-worker` 和项目所用的工具。Linux、macOS 和原生 Windows 都使用系统 OpenSSH 客户端，不需要 WSL。

## 准备 SSH 连接

在本机 `~/.ssh/config` 中为远端主机和登录用户设置固定别名，例如：

```sshconfig
Host devbox
    HostName build.example.net
    User alice
```

也可在 Web 或 Desktop 的「设置 → 系统与扩展 → SSH 配置」中编辑宿主账户 `~/.ssh/config` 的 `Host` 段。保存时，宿主运行 `ssh -G`，按 `localhost` 求值草稿而不建立 SSH 连接。OpenSSH 报错时保留草稿，不覆盖原文件。检查期间可能执行匹配的 `Match exec`。

如需指定端口、IPv6 地址或密钥，在同一段配置中设置。更换主机或登录用户时请使用新别名，以免沿用原工作区的会话和信任设置。

先用 `ssh devbox` 登录，核对主机密钥，然后退出。opi 需要非交互认证。远端非交互会话必须能从 `PATH` 启动 `opi-remote-worker`。Linux 和 macOS 还需要绝对路径 `$HOME` 和 `PATH` 中的 `bash`。Windows 只用模型的 PowerShell 工具时无需安装 Bash。

## 构建并安装 worker

在本地 opi 仓库中按**远端**平台构建。例如，远端使用 Linux x64 和 glibc：

```bash
bun run build:remote-worker --target linux-x64
ssh devbox 'mkdir -p ~/.local/bin'
scp dist/linux-x64/remote-worker/opi-remote-worker devbox:.local/bin/opi-remote-worker.new
ssh devbox 'chmod 755 ~/.local/bin/opi-remote-worker.new && mv ~/.local/bin/opi-remote-worker.new ~/.local/bin/opi-remote-worker'
```

Linux 支持 `linux-x64`、`linux-arm64` 和对应的 `-musl` 目标。macOS 使用 `darwin-x64` 或 `darwin-arm64`。Windows 使用 `windows-x64` 或 `windows-arm64`，将对应目录中的 `opi-remote-worker.exe` 放入登录用户的 `PATH`。不指定 `--target` 时构建本机平台，产物在 `dist/remote-worker/`。只需复制可执行文件，远端无需另装 Node.js 或 Bun。

如果远端已有 Node 或 Bun，可改用[不含运行时的归档](../reference/runtime/build.md#使用系统运行时)。更新归档前先关闭使用旧 worker 的 SSH 工作区。下面将 Linux x64 glibc 包安装到用户目录，并把启动器链接到非交互 SSH 的 `PATH`：

```bash
bun run tar:remote-worker --target linux-x64
scp dist/linux-x64/remote-worker/opi-remote-worker-linux-x64.tar.zst devbox:worker.tar.zst
ssh devbox 'mkdir -p ~/.local/lib/opi-worker ~/.local/bin && tar --zstd -xf ~/worker.tar.zst -C ~/.local/lib/opi-worker && ln -sfn ~/.local/lib/opi-worker/app/opi-remote-worker ~/.local/bin/opi-remote-worker'
```

远端需要能解压 zstd 的 tar。启动器优先使用 `PATH` 中的 Node，找不到时使用 Bun。此方式不继承构建机 Bun 的 glibc 要求，但目标系统仍须能加载包中的原生模块。

验证 Unix 远端的安装：

```bash
ssh -o BatchMode=yes devbox 'command -v opi-remote-worker && command -v bash'
```

更新 opi 时，从同一份源码重新构建并替换远端 worker，再打开新的 SSH 工作区。opi 不会上传或更新 worker，也不协商协议版本。

## 打开项目

连接时，路径留空或填 `~` 都会打开远端登录用户的主目录。`repo/o-pi` 和 `~/repo/o-pi` 都指向远端的 `$HOME/repo/o-pi`。也可指定远端原生绝对路径，例如 `opi --ssh devbox:/srv/app` 或 `opi --ssh "winbox:C:/My Projects/app"`。

在 Web 或 Desktop 中，打开工作区选择器，选择“远程”→“连接 SSH 工作区…”。在“主机名”中填入 `devbox`，在“远端路径”中填入 `repo/o-pi`，然后点击“连接”。也可以用 `opi-web --cwd ssh://devbox:repo/o-pi` 或 `opi-desktop --workspace ssh://devbox:repo/o-pi` 打开同一项目。`ssh://devbox/srv/app` 仍指向绝对路径 `/srv/app`。Web 使用运行 opi-web 的机器的 SSH 配置。界面与文件预览见[工作区与文件](../reference/gui/workspace.md)。

在 CLI 中运行：

```bash
opi --ssh devbox:repo/o-pi
```

只运行 `opi --ssh devbox` 会打开远端用户的主目录。TUI 会显示主机别名和工作目录。有 Bash 时可以输入 `!pwd` 核对位置。Windows 默认启用模型工具 `powershell`，也可启用 `bash`。手动 `!` 始终运行远端 Bash，未安装 Bash 时不改用 PowerShell。项目依赖和测试命令都需要在远端安装。

模型凭据和审批留在本机。项目的 `AGENTS.md` 无需信任即可进入上下文。自动加载项目技能以及 `.pi/SYSTEM.md`、`.pi/APPEND_SYSTEM.md` 需要信任项目。第三方扩展仍可访问本机文件，只启用你信任的扩展。

## 继续会话

要恢复某次会话，可复制 TUI 退出时打印的命令（Windows 上可粘贴到 PowerShell）。要继续同一工作区最近的会话，也可以运行：

```bash
opi --ssh devbox:repo/o-pi --continue
```

如果写文件或执行命令时断线，先检查远端结果再决定是否重试。opi 不会自动重放写入，也不会改在本机执行。

各工具的执行位置、配置来源和会话目录见 [SSH 工作区参考](../reference/runtime/ssh-workspace.md)。
