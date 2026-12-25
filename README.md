# opi

Orion's Pi Agent.

Web、Desktop 和 TUI 共用的编码代理。opi 管理会话、上下文与工具，使用 `pi-agent-core` 运行代理循环，使用 `pi-ai` 连接模型服务。

## 快速开始

本机构建需要 Bun >= 1.4.0。Web、TUI 和远程 worker 也可以用 [Podman 或 Docker 构建](docs/guides/getting-started.md#容器构建)，无需在本机安装 Bun。

```bash
git clone https://github.com/Orion-zhen/o-pi.git
cd o-pi
bun install --no-save
bun run build:web
./dist/web/opi-web --host 127.0.0.1
```

| 应用 | 本机构建命令 | 默认产物 |
| --- | --- | --- |
| Web | `bun run build:web` | `dist/web/opi-web`，Windows 为 `opi-web.exe` |
| Desktop | `bun run build:desktop` | `dist/desktop/release/` 下的平台安装包 |
| TUI | `bun run build:tui` | `dist/tui/opi`，Windows 为 `opi.exe` |
| [远程工作区 worker](docs/guides/remote-workspaces.md)（SSH、WSL、容器） | `bun run build:remote-worker` | `dist/remote-worker/opi-remote-worker` |

要使用系统运行时，可用 `bun run tar:web`、`tar:tui`、`tar:remote-worker` 或 `tar:desktop` 生成 `.tar.zst`，加 `--dir` 则只生成可运行目录。前三种使用 Node 或 Bun，Desktop 使用 Electron。见[构建与资源](docs/reference/development/build.md#使用系统运行时)。

构建和运行无需安装 Pi。配置和 JSONL 会话沿用 `~/.pi/agent/`，已有会话可原地续聊。完整步骤见[安装与启动](docs/guides/getting-started.md)。

## 文档

- [用户使用指南](docs/README.md#用户使用指南)：安装、配置、Web、Desktop 和 TUI、远程访问和排障。
- [参考文档](docs/reference/README.md)：按模块查询配置、接口、行为和实现机制。

## 搭配使用

- [dot-agents](https://github.com/Orion-zhen/dot-agents)：技能与提示词模板。
- [o-pet](https://github.com/Orion-zhen/o-pet)：桌面宠物。

## 致谢

感谢 [lzhao013](https://github.com/lzhao013-web) 提供测试反馈、想法讨论和代码贡献。
