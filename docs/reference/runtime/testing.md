# 测试

测试规则见根目录 [AGENTS.md](../../../AGENTS.md)。构建使用 Bun，Vitest 需要 Node.js >= 22.19.0。

## 类型与业务测试

```bash
bun run typecheck
bun run vitest run tests/harness/<模块>
bun run test tests/cli tests/rpc
```

`bun run test` 先构建 TUI，再运行 Vitest。只验证源码时直接运行定向 Vitest 用例，避免重复构建。

| 目录 | 范围 |
| --- | --- |
| `tests/harness/` | 业务模块和 SDK 工具流程 |
| `tests/tui/` | 终端界面和呈现 |
| `tests/cli/`、`tests/rpc/` | 真实入口和协议 |
| `tests/gui/frontend/` | 按前端模块组织的单元测试和 Web E2E |
| `tests/gui/host/` | GUI 宿主、配置、会话与工作区流程 |
| `tests/gui/helpers/` | GUI 共享夹具 |
| `tests/web/` | Web 服务和命令行入口 |
| `tests/desktop/` | Electron 单元测试、原生 E2E 和后端集成测试 |
| `tests/build/` | 构建产物验证 |
| `tests/helpers/` | 共享测试辅助代码 |

模型流程使用本地 HTTP 服务，配置和认证通过临时 HOME 隔离。

## SSH 工作区

在 Linux 或 macOS 上，确保 `ssh`、`sshd` 和 `ssh-keygen` 在 `PATH` 中。测试在本机启动临时 SSH 服务，把构建产物放入测试账户的 `PATH`。部分用例还会在远端运行 Node.js 脚本。以下命令验证工作区连接、工具调用的传输量、取消和 CLI 续聊：

```bash
bun run build:remote-worker
OPI_TEST_SSHD=1 bun run test tests/harness/remote-workspaces tests/cli/ssh.test.ts
```

原生 Windows 上，将 `OPI_TEST_WINDOWS_SSH_TARGET` 设为已预装 worker 并配置非交互认证的 Linux 或 macOS 主机别名，再运行 `bun run vitest run tests/harness/remote-workspaces/native-windows.test.ts`。

要从任意宿主验证只有 PowerShell 的 Windows 远端，将 `OPI_TEST_POWERSHELL_ONLY_SSH_TARGET` 设为该机的 SSH 别名，运行 `bun run vitest run tests/harness/remote-workspaces/powershell-only.test.ts`。

## Web 界面

需要验证页面交互或打包资源时，选择对应文件运行无头测试：

```bash
bun run test:gui tests/gui/frontend/features/preferences/preferences.e2e.ts --project=desktop
```

此处 `desktop` 是浏览器大屏视口，`phone` 是窄屏视口。`test:gui` 构建回放测试读取的 `dist/gui/` 和集成测试启动的 Web 程序，再使用已安装的 Playwright Chromium 运行用例。窄屏测试覆盖布局，触摸与真机兼容需要另行验证。

## Electron

`test:desktop` 构建桌面应用目录并运行原生用例，会启动可见窗口。运行前取得用户同意，并使用隔离显示环境。Linux 示例：

```bash
xvfb-run -a bun run test:desktop tests/desktop/desktop-protocol.e2e.ts
```

仅检查打包后端的 Node 模式启动与退出时，可选择不创建窗口的用例：

```bash
bun run test:desktop tests/desktop/desktop-runtime.integration.ts
```

测试进程设置 `OPI_NO_NOTIFICATIONS=1`，关闭系统通知并保留审批交互。通知单元测试模拟系统 API。

## 独立产物

验证 Linux x64 的 TUI 归档能在 Node 和 Bun 下启动子代理：

```bash
bun run tar:tui
OPI_TEST_TUI_ARCHIVE=dist/tui/opi-linux-x64.tar.zst bun run test tests/cli/cli.test.ts -t '子代理使用原配置'
```

Linux 可通过 Podman 检查无 Node/Bun、无仓库挂载时的二进制运行：

```bash
OPI_CONTAINER_IMAGE=docker.io/library/eclipse-temurin:17-jdk bun run test tests/cli/container.test.ts
```

容器挂载临时测试目录，通过宿主网络访问本地模型服务。镜像需要可运行产物的 glibc，且不预装 Node/Bun。

性能测量见[基准](benchmark.md)。
