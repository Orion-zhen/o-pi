# 测试

测试规则见根目录 [AGENTS.md](../../../AGENTS.md)。构建使用 Bun，Vitest 需要 Node.js >= 22.19.0。

## 类型与业务测试

```bash
bun run typecheck
bun run vitest run tests/harness/tools/files tests/harness/context
```

`bun run test` 直接运行 Vitest，可附加测试目录或文件路径。

| 目录 | 范围 |
| --- | --- |
| `tests/harness/` | 业务模块、会话回放和工具流程 |
| `tests/host/` | 共享宿主、配置、会话、历史转换、附件与工作区流程 |
| `tests/client/` | 会话列表、模型目录、消息分组与会话树 |
| `tests/gui/frontend/` | 按前端模块组织的单元测试和 Web E2E |
| `tests/gui/backend/` | 请求校验、增量同步、Web 服务与文件响应 |
| `tests/gui/helpers/` | GUI 共享夹具 |
| `tests/web/` | Web 服务和命令行入口 |
| `tests/tui/` | 全屏终端、键鼠操作、会话和图片渲染 |
| `tests/desktop/` | Electron 单元测试、原生 E2E 和后端集成测试 |
| `tests/build/` | 构建产物验证 |
| `tests/helpers/` | 共享测试辅助代码 |
| [`tests/pi/`](../../../tests/pi/) | Pi 与 opi 的[双向兼容验证](upstream.md#验证)，通过 `bun run test:pi` 单独运行 |

模型流程使用本地 HTTP 服务，配置和认证通过临时 HOME 隔离。验证发行构建时，从没有 `node_modules`、`dist` 和锁文件的工作副本安装，使用空 HOME。审批测试为父子进程设置独立于工作区的临时目录。

```bash
bun install
bun pm ls --all
bun run typecheck
bun run build
bun run build:remote-worker
bun scripts/build.mjs tar web desktop tui remote-worker --dir
OPI_GUI_TEST_BINARY="$PWD/dist/web/opi-web" bun run test tests/web tests/gui/backend tests/harness/session tests/harness/runtime tests/host
```

检查安装树和发行资源，确认无需额外的 Pi 安装。Web 和 TUI 的单文件及目录包应能在仓库外用 `--help` 启动，目录包须保留完整 `app/`。

## SSH 工作区

在 Linux 或 macOS 上，确保 `ssh`、`sshd` 和 `ssh-keygen` 在 `PATH` 中。测试在本机启动临时 SSH 服务，把构建产物放入测试账户的 `PATH`。部分用例还会在远端运行 Node.js 脚本。以下命令验证工作区连接、工具调用的传输量、取消、远程续聊和文件预览：

```bash
bun run build:remote-worker
OPI_TEST_SSHD=1 bun run test tests/harness/workspace/remote tests/host tests/gui/backend/web-server.test.ts
```

原生 Windows 上，将 `OPI_TEST_WINDOWS_SSH_TARGET` 设为已预装 worker 并配置非交互认证的 Linux 或 macOS 主机别名，再运行 `bun run vitest run tests/harness/workspace/remote/native-windows.test.ts`。

要从任意宿主验证只有 PowerShell 的 Windows 远端，将 `OPI_TEST_POWERSHELL_ONLY_SSH_TARGET` 设为该机的 SSH 别名，运行 `bun run vitest run tests/harness/workspace/remote/powershell-only.test.ts`。

## Web 界面

需要验证页面交互或打包资源时，选择对应文件运行无头测试：

```bash
bun run test:gui tests/gui/frontend/forms/settings-layout.e2e.ts tests/gui/frontend/features/chat/tools/codemode.e2e.ts --project=desktop
```

`desktop` 和 `phone` 分别使用大屏和窄屏视口。窄屏测试覆盖布局，触摸与真机兼容需要另行验证。

`test:gui` 构建回放测试读取的 `dist/gui/` 和集成测试启动的 Web 程序，再依次查找系统安装的 Chrome、Edge、Chromium、Brave 和 Vivaldi，使用找到的第一个浏览器。macOS 和 Windows 查找常用安装目录，Linux 查找 `PATH`。

未找到系统浏览器时，测试使用 Playwright 已安装的 Chromium 或无头模式专用的 Chromium Headless Shell。测试不会自动下载浏览器。如果两者都未安装，可运行 `bun run playwright install --only-shell chromium`。

## Electron

`test:desktop` 构建桌面应用目录并运行原生用例，会启动可见窗口。运行前取得用户同意，并使用隔离显示环境。Linux 示例：

```bash
xvfb-run -a bun run test:desktop tests/desktop/desktop-protocol.e2e.ts
```

检查打包后端的 Node 模式和 Utility Process 时，可选择不创建窗口的用例：

```bash
bun run test:desktop tests/desktop/desktop-runtime.integration.ts
```

测试进程设置 `OPI_NO_NOTIFICATIONS=1`，关闭系统通知并保留审批交互。通知单元测试模拟系统 API。

性能测量见[基准](benchmark.md)。
