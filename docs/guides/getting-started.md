# 安装与启动

## 准备

先获取源码，以下命令都在仓库根目录执行：

```bash
git clone https://github.com/Orion-zhen/o-pi.git
cd o-pi
```

无需安装 Pi。运行时按功能使用 Bash、Git 和语言服务器等外部程序。

### 本机构建

安装 Bun >= 1.4.0，执行 `bun install --no-save`，再按下文的应用说明构建。Desktop 首次构建或运行时可能下载 Electron。

### 容器构建

Web、TUI 和远程 worker 可以用 Podman 或 Docker BuildKit 构建，无需在本机安装 Bun 或项目依赖。容器只用于构建，导出的程序直接在目标系统上运行。

例如，在 Linux x64 glibc 系统上构建并启动 Web：

```bash
podman build --build-arg APP=web -o type=local,dest=dist .
./dist/linux-x64/web/opi-web --cwd /path/to/project --host 127.0.0.1
```

使用 Docker 时将 `podman` 换成 `docker`。用 `APP` 选择应用，用 `TARGET` 指定运行平台。下文的构建命令和路径以本机构建为例，容器构建的命令和产物路径见[构建与资源](../reference/development/build.md#容器构建)。

## Web

```bash
bun run build:web
./dist/web/opi-web --cwd /path/to/project --host 127.0.0.1
```

打开启动输出中的地址。`opi-web --help` 列出启动选项，`-p` 指定监听端口，`-p 0` 自动分配。Windows 产物名为 `opi-web.exe`。其他设备访问见[远程访问](remote-access.md)。

## Desktop

构建应用目录并启动桌面预览：

```bash
bun run dev:desktop
```

制作当前平台的安装包：

```bash
bun run build:desktop
```

产物位于 `dist/desktop/release/`：

| 平台 | 文件 |
| --- | --- |
| Linux | `opi-desktop.AppImage` |
| macOS | `opi-desktop.dmg` |
| Windows | `opi-desktop.exe`，NSIS 安装程序 |

构建使用当前系统和 CPU 架构。桌面包未配置签名、公证和自动更新。

## TUI

在交互式终端中直接运行源码，或构建独立的 `opi` 命令。

```bash
bun run dev:tui --cwd /path/to/project
```

```bash
bun run build:tui
./dist/tui/opi --cwd /path/to/project
```

不指定工作区时使用当前目录。用 `opi --ssh devbox:~/repo/app` 或 `opi --container docker@dev:/app` 打开[远程工作区](remote-workspaces.md#打开项目)。在 Windows 上还可用 `opi --wsl Ubuntu:~/repo/app`。省略 `:路径` 时打开远端 worker 的启动目录。

把 `dist/tui` 加入 `PATH` 后可直接运行 `opi`。Windows 单文件程序名为 `opi.exe`。使用系统 Node 或 Bun 时，可用 `bun run tar:tui` 打包，或用 `bun run tar:tui --dir` 生成 `dist/tui/app/`。

全屏界面左侧是对话和输入框，右侧是可切换的面板。终端宽度达到 100 列时默认停靠面板。窄屏启动时面板收起，打开后居中悬浮。缩放窗口会保留已打开的面板和当前页签。

顶栏显示会话标题、工作区路径、Git 分支和运行状态。点击工作区路径或 Git 分支名可打开文件面板。输入框边线随思考等级变色，输入 Shell 命令时变绿。`!` 会将结果计入上下文，`!!` 则排除结果。运行时上沿显示当前阶段、用时和停止入口。

底栏左侧显示可用工具数和上下文占用率，右侧显示 `provider/model_id:think_level`。空间充足时还会显示上下文容量、累计输入和输出（`↑`、`↓`）、缓存读取和写入（`R`、`W`）、最近一次缓存命中率和费用。`~$` 表示估算费用。点击用量可查看完整统计。

按 `Enter` 发送，`Shift+Enter` 或 `Ctrl+J` 换行。`/` 可模糊查找命令，`@` 逐级补全当前工作区的文件和目录。用方向键选中候选，按 `Tab` 填入。文件引用只插入路径，含空格的路径自动加引号。按 `Ctrl+R` 搜索工作区的输入历史，选中后插入光标处。按 `F1` 或输入 `/help` 查看帮助。

在输入框按 `Ctrl+V` 从终端剪贴板粘贴图片。本地和 SSH 会话都使用 OSC 5522，终端可能会请求授权。支持 PNG、JPEG、WebP 和 GIF。可连续粘贴多张图片，也可不输入文字直接发送。点击 `[图片 1]` 等标签可移除对应图片，光标在正文开头时按 `Backspace` 移除最后一张。粘贴文字仍用终端原有的快捷键。

模型工作时，按 `Enter` 发送引导消息，按 `Alt+Enter` 或 `Ctrl+Q` 排队跟进，等当前回复结束后再发送。按 `Alt+↑` 或 `Alt+Q`，也可以点击「取回编辑」或底栏的排队数，将尚未投递的消息按引导、跟进的顺序放到草稿前。取回消息不会停止当前回复。

| 操作 | 鼠标 | 键盘或命令 |
| --- | --- | --- |
| 恢复会话 | 点击顶栏会话标题 | 按 `F6` 聚焦侧栏，切到会话列表后选择并按 `Enter` |
| 查看统计 | 点击顶栏状态或底栏的上下文用量 | `/stats` |
| 选择工具 | 点击底栏的工具图标或数量 | `/tools` |
| 选择模型和思考等级 | 点击底栏的模型名或思考等级 | `Ctrl+L` 或 `/model` 选模型，`Shift+Tab` 循环切换思考等级，`/thinking` 打开列表 |
| 管理常用模型 | 在模型选择器点击「管理常用」 | `/scoped-models`，或在模型选择器按 `Ctrl+G` |
| 开关面板 | 点击「面板」 | `Ctrl+B` 或 `/panel`，`F6` 切换焦点 |
| 切换面板内容 | 点击会话、分支、文件或统计 | `/tree`、`/files`、`/stats`，面板内用左右方向键 |
| 查看遥测 | | `/telemetry` 打开浮窗，`Esc` 关闭 |
| 浏览对话 | 滚轮翻阅，点击思考或卡片展开、收起 | `PgUp`、`PgDn` 翻页，`Ctrl+↑/↓` 跳到相邻提问，`Ctrl+Shift+F` 搜索，`Ctrl+T` 显示或隐藏思考，`Ctrl+O` 展开或收起工具输出、技能和摘要 |
| 复制 | 拖动选择文字 | `Ctrl+X` 复制选区，无选区时复制最后回复 |
| 取消或停止 | 点击浮窗关闭按钮或「停止」 | `Esc` 先关闭补全或浮窗，再停止生成。空闲时可用 `Esc` 取消尚未发送的 `!` 命令 |
| 退出 |  | 空闲时 `Ctrl+C` 清空草稿，一秒内再按一次退出。也可在空输入框按 `Ctrl+D`，或输入 `/quit` |

工具卡片收起时只显示一行调用信息和状态。点击卡片或按 `Ctrl+O` 展开后可查看完整调用、输出和耗时。单行替换会反显改动的词。

长思考默认预览三行。隐藏思考后，仍可点击「展开思考」单独查看。用户消息和工具结果中的图片随对话滚动。支持 Kitty 图形协议的终端使用原生图片，其他终端显示彩色字符预览。

聚焦会话或分支面板后，按 `/` 搜索，`Enter` 打开所选项，`Esc` 先退出搜索。输入多个关键词时用空格分隔。会话面板先匹配标题，再搜索当前工作区的提问和回复。

输入 `/files` 打开工作区文件树。用 `↑`、`↓` 选中路径，按 `Enter` 展开或收起目录、预览文件。按 `/` 模糊搜索文件路径，按 `Ctrl+G` 在文件树和 Git 变更之间切换。Git 忽略的文件可以逐级浏览，不参与路径搜索。

文件树默认预览原文，Git 变更默认显示差异。按 `d` 切换原文和差异，按 `/` 搜索当前内容，按 `Enter` 跳到下一处。`Esc` 先退出搜索，再返回文件列表。在列表或预览中按 `@`，即可把文件路径插入草稿。文本预览上限为 512 KiB，图片预览上限为 16 MiB。

空闲且输入框为空时，连按两次 `Esc` 打开分支。当前路径排在前面，`●` 标记当前可见的末端。按 `Ctrl+U` 只看提问，再按一次恢复全部。选中消息后可以编辑标签，或选择「总结后切换」并填写总结要求。标签留空即清除，总结要求留空则使用默认指令。

输入 `/model` 和搜索词后，按 `Tab` 或点击候选填入完整的 `provider/model_id`。按 `Enter` 直接切换精确匹配的模型，其他搜索词会带入模型选择器。选择器支持按服务、名称、ID 或标签搜索。有常用模型时，按 `Tab` 切换常用和全部。在模型或思考级别选择器按 `Ctrl+S` 会把模型和思考级别一起设为启动默认值。

在 `/scoped-models` 中点击或按 `Enter` 增删常用模型，`Alt+↑/↓` 调整顺序，`Ctrl+Enter` 直接选用。按 `Ctrl+A` 全选或 `Ctrl+X` 清空当前筛选结果，`Ctrl+P` 切换同一服务的所有模型。修改立即作用于当前会话，按 `Ctrl+S` 才保存常用列表及顺序。回到输入框后，`Ctrl+P` 正向循环，`Alt+P` 或 `Ctrl+Shift+P` 反向循环。没有可用的常用模型时，在全部可用模型间循环。

TUI 根据终端返回的背景色调整明暗配色。无法读取背景色时，用户消息左侧显示竖线。Git 分支、关闭按钮和底栏图标使用 Nerd Fonts 字形。工具图标在普通模式下为扳手，启用 MCP 时为拼块，Codemode 下为代码符号。

在 `/tools`、`/mcp` 和 `/settings` 中可直接输入筛选，点击选项、按空格或 `Enter` 连续切换开关。`Esc` 返回上级或关闭浮窗。工具选择即时作用于当前会话，需要保存为默认值时在 `/tools` 中按 `Ctrl+S`。更多操作见[命令索引](../reference/host/commands.md)。

## 配置与会话

Web、Desktop 和 TUI 沿用 `~/.pi/agent/` 下的 `auth.json`、`models.json`、`mcp.json` 和原生 JSONL 会话。opi 行为配置放在 `configs/`。可通过 `PI_CODING_AGENT_DIR` 或 Web、TUI 的 `--agent-dir` 指定目录。已有会话在历史列表中直接打开，导入会另建副本。在界面中登录或按[配置指南](configuration.md)添加模型服务。Web 读取服务端电脑的数据。

Web 和 TUI 是包含 Bun 运行时的单文件程序，Desktop 包含 Electron。运行产物无需另外安装 Node.js 或 Bun。

## 从源码运行

```bash
bun run dev:web
```

`dev:web` 先构建前端，再启动 Web 后端。前端修改后重新运行该命令。

`bun run build` 构建 Web、Desktop 和 TUI。远程工作区另需 `bun run build:remote-worker`。打包资源和构建选项见[构建与资源](../reference/development/build.md)。

## 升级

容器构建请在 `git pull` 后[刷新镜像和依赖](../reference/development/build.md#容器构建)。本机构建按以下步骤更新：

```bash
git pull
rm -f bun.lock
bun install --no-save --no-cache
bun run build
```

仓库不提交锁文件，依赖版本以 `package.json` 为准。验证产物后再替换原程序，运行中的实例需要重启。验证命令见[测试](../reference/development/testing.md)。

opi 采用滚动更新，升级时重新构建或替换应用。工具和命令由 opi 静态装配，个人技能与命令模板继续从配置目录读取。
