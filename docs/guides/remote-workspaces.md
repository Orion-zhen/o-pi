# 打开远程工作区

在宿主运行 opi，在项目所在的系统读写文件、运行命令，无需把项目复制到宿主。可以连接 [SSH 主机](#ssh)、[运行中的容器](#容器)或 Windows 上的 [WSL 发行版](#wsl)。Web 的宿主是运行 `opi-web` 的机器，不是浏览器所在的机器。

目标系统须能从非交互会话的 `PATH` 启动 `opi-remote-worker`。按目标平台安装 worker 和项目所需的工具。更新 opi 时，从同一份源码重新构建并替换 worker，再打开工作区。opi 不会自动上传或更新 worker，也不协商协议版本。

下文用本机 Bun 构建单文件 worker，也可改用[容器构建](../reference/development/build.md#容器构建)。指定相同目标平台时，两种方式的产物路径和安装步骤相同。远端无需安装 Node.js 或 Bun。

## SSH

Linux、macOS 和原生 Windows 宿主都使用系统 OpenSSH 客户端。在宿主的 `~/.ssh/config` 中为远端主机和登录用户设置固定别名：

```sshconfig
Host devbox
    HostName build.example.net
    User alice
```

如需指定端口、IPv6 地址或密钥，在同一段配置中设置。更换主机或登录用户时请使用新别名，以免沿用原工作区的会话和信任设置。也可在 Web 或 Desktop 的“设置 → 系统管理 → SSH 配置”中编辑 `Host` 段。保存时，宿主运行 `ssh -G`，按 `localhost` 求值草稿而不建立连接。OpenSSH 报错时保留草稿，不覆盖原文件。检查期间可能执行匹配的 `Match exec`。

先用 `ssh devbox` 登录，核对主机密钥，然后退出。opi 需要非交互认证。Linux 和 macOS 远端还需要绝对路径 `$HOME` 和 `PATH` 中的 `bash`。Windows 远端只用模型的 PowerShell 工具时无需安装 Bash。

在宿主的 opi 仓库中按远端平台构建并安装 worker。以下示例适用于 Linux x64 glibc：

```bash
bun run build:remote-worker --target linux-x64
ssh devbox 'mkdir -p ~/.local/bin'
scp dist/linux-x64/remote-worker/opi-remote-worker devbox:.local/bin/opi-remote-worker.new
ssh devbox 'chmod 755 ~/.local/bin/opi-remote-worker.new && mv ~/.local/bin/opi-remote-worker.new ~/.local/bin/opi-remote-worker'
ssh -o BatchMode=yes devbox 'command -v opi-remote-worker && command -v bash'
```

其他平台请替换[构建目标](../reference/development/build.md#交叉编译)和产物路径。Windows 将 `opi-remote-worker.exe` 放入登录用户的 `PATH`。本机构建不指定 `--target` 时使用宿主平台，产物在 `dist/remote-worker/`。

如果远端已有 Node 或 Bun，也可安装[不含运行时的归档](../reference/development/build.md#使用系统运行时)。远端需要能解压 zstd 的 tar。更新前先关闭使用旧 worker 的工作区：

```bash
bun run tar:remote-worker --target linux-x64
scp dist/linux-x64/remote-worker/opi-remote-worker-linux-x64.tar.zst devbox:worker.tar.zst
ssh devbox 'mkdir -p ~/.local/lib/opi-worker ~/.local/bin && tar --zstd -xf ~/worker.tar.zst -C ~/.local/lib/opi-worker && ln -sfn ~/.local/lib/opi-worker/app/opi-remote-worker ~/.local/bin/opi-remote-worker'
```

启动器优先使用 `PATH` 中的 Bun，找不到时才使用 Node。此方式不继承构建机 Bun 的 glibc 要求，但目标系统仍须能加载包中的原生模块。

## WSL

在 Windows 的 PowerShell 中运行 `wsl --list --quiet`，记下发行版名称。以下示例在 Windows 仓库根目录为 `Ubuntu` 安装 Linux x64 glibc worker：

```powershell
bun run build:remote-worker --target linux-x64
wsl -d Ubuntu --exec sudo install -m 755 dist/linux-x64/remote-worker/opi-remote-worker /usr/local/bin/opi-remote-worker
```

ARM64 或 musl 发行版请替换构建目标和产物路径。也可使用[依赖发行版内 Node 或 Bun 的构建](../reference/development/build.md#使用系统运行时)。

## 容器

宿主须能通过 `docker`、`podman` 或 `nerdctl` 访问运行中的容器。Linux 容器内需要绝对路径 `$HOME`，并且 `PATH` 中有 `opi-remote-worker` 和 `bash`。opi 只执行 `exec -i`，不启动或停止容器。

例如，连接 Podman 容器 `dev`，打开容器默认工作目录：

```bash
opi --container podman@dev
```

在 Web 或 Desktop 中，打开“远程”→“连接远程工作区”→“容器”，选择 `docker` 或 `podman`，填写容器名称或 ID。远端路径留空，点击“连接”。

## 打开项目

| 入口 | SSH 主机 | WSL 发行版 | 容器 |
| --- | --- | --- | --- |
| TUI | `opi --ssh devbox:~/repo/app` | `opi --wsl Ubuntu:~/repo/app` | `opi --container docker@dev:/app` |
| Web | `opi-web --cwd ssh://devbox:~/repo/app` | `opi-web --cwd wsl://Ubuntu:~/repo/app` | `opi-web --cwd container://docker@dev/app` |
| Desktop | `opi-desktop --workspace ssh://devbox:~/repo/app` | `opi-desktop --workspace wsl://Ubuntu:~/repo/app` | `opi-desktop --workspace container://docker@dev/app` |

TUI 的 `--ssh`、`--wsl`、`--container` 和 `--cwd` 只能选一个。`--wsl` 仅在 Windows 上可用。

远端 worker 解析路径。留空时打开 worker 启动时的工作目录，容器中通常是 `WORKDIR`。填写 `~` 打开远端用户的主目录。`repo/app` 和 `~/repo/app` 都从主目录算起。绝对路径使用目标系统的格式，如 `/srv/app` 或 `ssh://winbox:C:/My Projects/app`。`ssh://devbox/srv/app` 指向绝对路径 `/srv/app`。

在 Web 或 Desktop 的工作区选择器中，打开“远程”→“连接远程工作区”。默认方式为 SSH，填写主机别名。Windows 宿主还可选择 WSL，填写发行版名称。输入远端路径后点击“连接”。文件预览见[工作区与文件](../reference/gui/workspace.md)。

模型凭据和审批留在宿主。项目的 `AGENTS.md` 无需信任即可进入上下文，自动加载项目技能和系统提示词则需要项目信任。

## 继续会话

在 Web 或 Desktop 的会话列表中选择远程会话即可继续。打开历史会话时，宿主会自动重新连接对应的工作区。

如果写文件或执行命令时断线，先检查远端结果再决定是否重试。opi 不会自动重放写入，也不会改在宿主执行。各工具的执行位置、配置来源和会话目录见[远程工作区参考](../reference/remote-worker.md)。
