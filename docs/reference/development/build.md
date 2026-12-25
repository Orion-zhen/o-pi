# 构建与资源

本机构建和[容器构建](#容器构建)共用 `scripts/build.mjs`。本机构建需要 Bun >= 1.4.0。仓库不提交锁文件。opi 采用滚动更新，GUI 在构建时记录构建时间、直接运行依赖的实际安装版本和可用的 Git 提交 ID。桌面包使用 UTC 构建日期填写 electron-builder 要求的版本字段。安装与升级步骤见[使用指南](../../guides/getting-started.md)。

## 目标

| 命令 | 结果 |
| --- | --- |
| `bun run build` | 构建 Web、Desktop 和 TUI |
| `bun run build:remote-worker` | SSH、WSL 和容器共用的远程 worker 单文件程序，见[部署步骤](../../guides/remote-workspaces.md) |
| `bun run build:web` | Web 单文件程序和内嵌前端 |
| `bun run build:desktop` | Electron 应用和当前平台安装包 |
| `bun run build:tui` | 全屏终端程序 `dist/tui/opi`，Windows 为 `opi.exe` |
| `bun run build:gui` | 生成供源码开发使用的 `dist/gui/` 和 `dist/reader/` |
| `bun run build:android` | ARM64 调试包 `dist/android/opi.apk`，见 [Android 构建与安装](build-android.md) |
| `bun run tar:web`、`tar:tui`、`tar:remote-worker` | 依赖系统 Node 或 Bun 的 `.tar.zst` 包 |
| `bun run tar:desktop` | 依赖系统 Electron 的 `.tar.zst` 包 |
| `bun run tar:desktop --dir` | 只生成 `dist/desktop/app/` |
| `bun run dev:desktop` | 重新构建应用目录，成功后启动 Electron |
| `bun run dev:tui` | 用 Bun 直接运行 `src/tui/main.ts`，无需构建 GUI |

默认输出到 `dist/<应用>/`，指定 `--target` 时输出到 `dist/<平台>/<应用>/`。单文件、安装包、运行时归档和未压缩目录可并存。构建脚本在同一次构建中复用资源清单和原生模块，按 Bun 和 Node 分别编译共享 worker。桌面安装包与单文件程序并行构建。

Web 和 Desktop 共用前端和离线阅读器。`bun scripts/build.mjs gui web` 同时保留前端目录、离线阅读器和 Web 单文件程序，供 `test:gui` 使用。省略 `gui` 时，构建结束后删除临时前端和阅读器目录。

前端源码映射单独保存到 `dist/gui-maps/`，指定平台时保存到 `dist/<平台>/gui-maps/`，不随应用分发。下次构建同一输出目录的前端时会替换映射。需要保留排错信息时，请将映射与对应的程序一起归档。

Web、TUI 和远程 worker 由 `scripts/build/bun.mjs` 编译，Desktop 由 `scripts/build/desktop.mjs` 打包。

## 容器构建

用 Podman 或 Docker BuildKit 构建 Web、TUI 和远程 worker 的单文件程序。[Dockerfile](../../../Dockerfile) 使用官方 Bun 镜像，独立安装依赖，不使用本机的 Bun、`node_modules` 或 `bun.lock`。如果本机 Bun 依赖的 glibc 比目标系统新，可用容器构建，避免把本机 Bun 的版本要求带到目标系统。

在仓库根目录执行以下命令。使用 Docker 时将 `podman` 换成 `docker`。

| 应用 | 构建命令 | 导出的程序 |
| --- | --- | --- |
| Web | `podman build --build-arg APP=web -o type=local,dest=dist .` | `dist/linux-x64/web/opi-web` |
| TUI | `podman build --build-arg APP=tui -o type=local,dest=dist .` | `dist/linux-x64/tui/opi` |
| 远程 worker | `podman build -o type=local,dest=dist .` | `dist/linux-x64/remote-worker/opi-remote-worker` |

`APP` 默认为 `remote-worker`，`TARGET` 默认为 `linux-x64`。用 `--build-arg TARGET=<平台>` 选择[目标平台](#交叉编译)，产物导出到 `dist/<平台>/<应用>/`。例如：

```bash
podman build --build-arg APP=tui --build-arg TARGET=linux-arm64 -o type=local,dest=dist .
podman build --build-arg APP=remote-worker --build-arg TARGET=windows-x64 -o type=local,dest=dist .
```

仅修改源码时可复用依赖层。要同时更新基础镜像和依赖，在 `podman build` 后加 `--pull=always --no-cache`，或在 `docker build` 后加 `--pull --no-cache`。构建上下文不含 `.git`，Web 产物不记录提交 ID。

## 使用系统运行时

所有 `tar:*` 命令都接受 `--target`。不加 `--dir` 时，tar 调用 `PATH` 中的 `zstd` 生成 `<启动命令>-<平台>.tar.zst`。加 `--dir` 时，输出相同的 `app/` 目录并跳过压缩，无需 tar 或 zstd。原生模块仍需匹配目标 CPU、操作系统和 libc。

压缩固定使用 `zstd -T0 --auto-threads=logical`，按逻辑 CPU 数设置线程数。默认使用 zstd 的压缩等级，通常为 3。可用 `bun run tar:remote-worker --target linux-x64 --level 9` 指定等级。`--level` 接受 1 至 22 的整数，不能与 `--dir` 同用。低等级优先压缩速度，20 至 22 启用 `--ultra`，需要更多内存。

例如在空目录用 `tar --zstd -xf /path/to/opi-linux-x64.tar.zst` 解压，再运行 `./app/opi`。不要单独复制启动器。Unix 启动命令为 `opi`、`opi-web`、`opi-remote-worker` 和 `opi-desktop`，Windows 启动器带 `.cmd` 后缀。

远程 worker 优先使用 `PATH` 中的 Bun，找不到时才使用 Node。Web 和 TUI 优先使用 Node，找不到时才使用 Bun。使用 Node 22.19 或更新版本，或 Bun 1.4 或更新版本。启动器使用 Bun 时不会加载当前目录的 `.env` 和 `bunfig.toml`。Desktop 使用 `PATH` 中的 `electron`，构建使用的版本记录在 `app/package.json` 的 `engines.electron` 中。

## 前端分块

Web 和 Desktop 共用 `vite.gui.config.ts`。PDF、代码编辑器、设置、文件差异、公式和 Mermaid 保留功能级动态导入。公式引擎与字形一起加载，不为满足单块大小限制改写上游模块。

Mermaid 解析器的内部转导出合并为一个按需加载块。共享依赖按入口使用关系分组并合并小块，保留图表类型和 ELK 布局的加载边界。分块不设统一大小上限，加载成本按启动和实际功能使用场景评估。

## 交叉编译

`--target <平台>` 的可选值如下。

| 系统 | x64 | arm64 |
| --- | --- | --- |
| Linux glibc | `linux-x64` | `linux-arm64` |
| Linux musl | `linux-x64-musl` | `linux-arm64-musl` |
| Windows | `windows-x64` | `windows-arm64` |
| macOS | `darwin-x64` | `darwin-arm64` |

```bash
bun run build:web --target linux-arm64
bun run build:tui --target linux-x64-musl
bun run build:desktop --target windows-x64
bun run build --target darwin-arm64
```

指定 `--target` 且未指定应用时构建 Web，构建 Desktop、TUI 或远程 worker 需显式指定目标。即使目标平台与本机相同，指定参数后也使用 `dist/<平台>/<应用>/` 输出目录。

Web、TUI 和远程 worker 使用 Bun 原生的 `compile.target`。Windows 文件名带 `.exe`，其他平台不带扩展名。Bun 按需下载并缓存目标运行时。

Desktop 使用 electron-builder 按目标系统和架构打包：

- Linux、Windows 和 macOS 分别生成 AppImage、NSIS 安装程序 `.exe` 和 DMG，位于 `dist/<平台>/desktop/release/`。
- Windows 使用完整 NSIS 安装包，不生成差分更新文件。默认压缩等级为 4，可用环境变量 `ELECTRON_BUILDER_COMPRESSION_LEVEL` 调整。
- Linux 交叉构建 Windows 安装包需要在 PATH 中安装系统 Wine。构建脚本设置 `USE_SYSTEM_WINE=true`，不下载 Wine，不使用 Docker。不要设置覆盖系统 Wine 的 `ELECTRON_BUILDER_WINE_TOOLSET_DIR`。
- Electron 不支持 Linux musl。macOS 安装包需在 macOS 上构建，Linux 安装包需在 Linux 或 macOS 上构建。

`platform.mjs` 统一映射 Bun 目标和原生包后缀。跨平台时，`native.mjs` 按平台后缀（包括 Linux 的 `-gnu` 或 `-musl`）选定 Canvas 的原生包，从当前安装的包读取声明的依赖版本，通过 `bun install --os/--cpu` 安装到临时目录，再将 `.node` 文件内嵌到产物，删除临时安装目录。安装禁用生命周期脚本，不改动仓库的 `package.json`、锁文件或 `node_modules`。目标平台与本机相同时复用已安装的原生包。

构建成功只说明生成了目标格式的程序。启动、原生模块和 worker 仍需在目标系统上验证。macOS 产物未配置开发者签名和公证。

## 内嵌资源

Web、TUI 和远程 worker 保留内嵌资源的目录结构，直接读取配置、WASM、PDF 资源和后台脚本，不创建 `~/.pi/cache/opi/`。Web 和 TUI 也从二进制读取文档。只有 Web 单文件包含前端和离线会话阅读器。

[资源收集脚本](../../../scripts/build/assets.mjs)从仓库收集默认配置、schema、文档和许可。Web、Desktop 和 TUI 携带 `docs/`，Web 和 Desktop 另带 `assets/reader/`。Vite 分别压缩离线阅读器、公式和图表渲染脚本。导出 HTML 时，opi 压缩完整会话，按所有分支的 Markdown 内容嵌入所需的渲染脚本。Codemode worker 来自 `pi-codemode/worker`，QuickJS 和图片处理 WASM 分别来自 `quickjs-wasi` 和 `@silvia-odwyer/photon-node`。远端 worker 不需要 GUI、离线阅读器或脚本沙箱。

模型通过 `read` 读取 `opi://docs/reference/harness/tools/codemode-scripts.md` 等随包文档。该路径只在文件读取工具中解析，由宿主提供，不能作为外部 Shell 路径。

Bun 负责加载原生模块。在 Linux 上，加载 `.node` 文件时 Bun 会将其写入临时目录。Unix 上的 `sudo` 不能执行二进制内的脚本。Web 和 TUI 仅在使用 sudo 密码助手时将脚本写入私有临时目录，命令结束后删除。

Desktop 包含 Electron 和应用资源，worker 与需要直接访问的原生资源按打包规则解包。

运行产物仍依赖平台基础库。Bash、Git、语言服务器由对应功能调用。

## 启动环境

单文件程序和目录包在启动时将随包的 `resources/` 设为 `PI_OPI_RESOURCE_DIR`。子进程和 worker 继承该目录。源码运行始终从仓库读取资源，不使用继承的 `PI_OPI_RESOURCE_DIR`。编译产物关闭当前工作目录的 `.env` 和 `bunfig.toml` 自动加载，应用仍可读取用户进程环境。

启动入口先分流 Discord 协调进程和无界面子代理。正常启动时，Web 和 TUI 在进程内创建 `AppHost`，Desktop 在 Electron Utility Process 中运行后端。Desktop 子代理同样使用 Utility Process，协调进程则使用 Electron 的 Node 模式。

## TypeScript 与测试

Bun 直接运行 TypeScript。`tsc` 只做类型检查，采用 `Preserve` / `Bundler`、`allowImportingTsExtensions`、`verbatimModuleSyntax` 和 `noEmit`。本地 TS 导入使用 `.ts` 后缀。

Vitest 需要 Node.js >= 22.19.0。检查方式见[测试](testing.md)。
