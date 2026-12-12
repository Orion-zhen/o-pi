# 安装与启动

## 准备

构建需要 Git 和 Bun >= 1.4.0。Desktop 首次构建或运行时可能下载 Electron。无需安装 Pi 或设置其安装路径。

```bash
git clone https://github.com/Orion-zhen/o-pi.git
cd o-pi
bun install --no-save
```

仓库可放在任意目录。运行时按功能使用 Bash、Git 和语言服务器等外部程序。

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

## 配置与会话

Web 和 Desktop 沿用 `~/.pi/agent/` 下的 `auth.json`、`models.json`、`settings.json` 和原生 JSONL 会话。可通过 `PI_CODING_AGENT_DIR` 或 Web 的 `--agent-dir` 指定目录。已有会话在历史列表中直接打开，导入会另建副本。在界面中登录或按[配置指南](configuration.md)添加模型服务。Web 读取服务端电脑的数据。

Web 是包含 Bun 运行时的单文件程序，Desktop 包含 Electron。运行产物无需另外安装 Node.js 或 Bun。

## 从源码运行

```bash
bun run dev:web
```

`dev:web` 先构建前端，再启动 Web 后端。前端修改后重新运行该命令。

`bun run build` 构建 Web 和 Desktop。远程工作区另需 `bun run build:remote-worker`。打包资源和构建选项见 [构建 Reference](../reference/runtime/build.md)。

## 升级

更新源码后重新安装依赖并构建需要的应用：

```bash
git pull
rm -f bun.lock
bun install --no-save --no-cache
bun run build
```

仓库不提交锁文件，依赖版本以 `package.json` 为准。验证产物后再替换原程序，运行中的实例需要重启。验证命令见[测试](../reference/runtime/testing.md)。

GUI 显示 [opi 更新日志](../../CHANGELOG.md)，升级仍需重新构建或替换应用。工具和命令由 opi 静态装配，个人技能与命令模板继续从配置目录读取。
