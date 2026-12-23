# 构建与资源

构建入口为 `scripts/build.mjs`，需要 Bun >= 1.4.0。仓库不提交锁文件。opi 采用滚动更新，GUI 在构建时记录 Git Commit ID、构建时间和直接运行依赖的实际安装版本。桌面包使用 UTC 构建日期填写 electron-builder 要求的版本字段。安装与升级步骤见[使用指南](../../guides/getting-started.md)。

## 目标

| 命令 | 结果 |
| --- | --- |
| `bun run build` | 构建 Web、Desktop 和 TUI |
| `bun run build:remote-worker` | SSH 与 WSL 共用的远程 worker 单文件程序，见[部署步骤](../../guides/remote-workspaces.md) |
| `bun run build:web` | Web 单文件程序和内嵌前端 |
| `bun run build:desktop` | Electron 应用和当前平台安装包 |
| `bun run build:tui` | 全屏终端程序 `dist/tui/opi`，Windows 为 `opi.exe` |
| `bun run build:gui` | 生成供源码开发使用的 `dist/gui/` 和 `dist/reader/` |
| `bun run build:android` | 可安装的 ARM64 调试包 `dist/android/opi.apk`，内含本机引擎和共享 GUI |
| `bun run build:android-engine` | 供嵌入式 Node 加载的 `dist/android/app/engine.mjs`、Worker 和资源，不生成 APK |
| `bun run tar:web`、`tar:tui`、`tar:remote-worker` | 依赖系统 Node 或 Bun 的 `.tar.zst` 包 |
| `bun run tar:desktop` | 依赖系统 Electron 的 `.tar.zst` 包 |
| `bun run tar:desktop --dir` | 只生成 `dist/desktop/app/` |
| `bun run dev:desktop` | 重新构建应用目录，成功后启动 Electron |
| `bun run dev:tui` | 用 Bun 直接运行 `src/tui/main.ts`，无需构建 GUI |

默认输出到 `dist/<应用>/`，指定 `--target` 时输出到 `dist/<平台>/<应用>/`。单文件、安装包、运行时归档和未压缩目录可并存。构建脚本在同一次构建中复用资源清单和原生模块，按 Bun 和 Node 分别编译共享 worker。桌面安装包与单文件程序并行构建。

Web 和 Desktop 共用前端和离线阅读器。`bun scripts/build.mjs gui web` 同时保留前端目录、离线阅读器和 Web 单文件程序，供 `test:gui` 使用。省略 `gui` 时，构建结束后删除临时前端和阅读器目录。

前端源码映射单独保存到 `dist/gui-maps/`，指定平台时保存到 `dist/<平台>/gui-maps/`，不随应用分发。下次构建同一输出目录的前端时会替换映射。需要保留排错信息时，请将映射与对应的程序一起归档。

Web、TUI 和远程 worker 由 `scripts/build/bun.mjs` 编译，Desktop 由 `scripts/build/desktop.mjs` 打包。构建使用 PATH 中的 Bun，制作分发产物时建议使用官方 Bun。

## 使用系统运行时

所有 `tar:*` 命令都接受 `--target`。不加 `--dir` 时，tar 调用 `PATH` 中的 `zstd` 生成 `<启动命令>-<平台>.tar.zst`。加 `--dir` 时，输出相同的 `app/` 目录并跳过压缩，无需 tar 或 zstd。原生模块仍需匹配目标 CPU、操作系统和 libc。

压缩固定使用 `zstd -T0 --auto-threads=logical`，按逻辑 CPU 数设置线程数。默认使用 zstd 的压缩等级，通常为 3。可用 `bun run tar:remote-worker --target linux-x64 --level 9` 指定等级。`--level` 接受 1 至 22 的整数，不能与 `--dir` 同用。低等级优先压缩速度，20 至 22 启用 `--ultra`，需要更多内存。

例如在空目录用 `tar --zstd -xf /path/to/opi-linux-x64.tar.zst` 解压，再运行 `./app/opi`。不要单独复制启动器。Unix 启动命令为 `opi`、`opi-web`、`opi-remote-worker` 和 `opi-desktop`，Windows 启动器带 `.cmd` 后缀。

远程 worker 优先使用 `PATH` 中的 Bun，找不到时才使用 Node。Web 和 TUI 优先使用 Node，找不到时才使用 Bun。使用 Node 22.19 或更新版本，或 Bun 1.4 或更新版本。启动器使用 Bun 时不会加载当前目录的 `.env` 和 `bunfig.toml`。Desktop 使用 `PATH` 中的 `electron`，构建使用的版本记录在 `app/package.json` 的 `engines.electron` 中。

## Android 本机引擎

`bun run build:android-engine [输出目录]` 替换输出目录下的 `app/`，默认输出目录为 `dist/android`。部署时复制整个 `app/`。目录不含 Node 运行时、React GUI 或原生 Canvas，当前用于文本工作区。它不是独立可执行程序，不启动 Web 服务。

宿主设置私有 `HOME`、`TMPDIR` 和工作目录后，导入 `engine.mjs`，调用 `const engine = startEngine(cwd, post)`。`post(json)` 和 `engine.receive(json)` 每次传递一条 JSON 字符串。入口立即返回，先发 `subscribe`，启动过程中可能需要回复项目信任对话框。

- 请求：`{ kind: "action" | "query", id, value: { sessionId, value } }`。`id` 是正整数，全局请求的 `sessionId` 为 `null`。按 `id` 匹配 `result` 或 `error`，不要依赖返回顺序。
- 事件：`{ kind: "delivery", value: GuiDelivery }`。沿用 GUI 的 `ack`、`observe`、`attention` 控制消息。处理完一批帧后确认最后一个帧 ID，否则发送窗口满后会暂停推送。
- 页面离开发送 `unsubscribe`。引擎保留 `AppHost` 和当前会话。再次订阅时，首帧从 ID 1 开始，包含 `client` 握手和当前完整状态。每次订阅使用新的 `GuiReceiver`，不沿用旧帧的确认和请求回调。仅在关闭引擎时调用 `await engine.dispose()`。宿主负责关闭消息通道。

### ARM64 Android 宿主

`android/` 用 Kotlin 绑定未导出的 `:engine` 服务。`EngineConnection` 的 `onReady` 触发后可用 `send(json)` 发送单行 JSON。`onMessage` 和 `onError` 在主线程回调。Binder 只递交本地套接字描述符，消息以 UTF-8 换行分帧，不监听网络端口。`close()` 释放连接，重绑复用同一进程内的 Node。运行时退出时结束服务进程。

服务根据 APK 的 `lastUpdateTime` 判断是否需要重新解包 `noBackupFilesDir/runtime` 下的脚本和资源。`HOME` 为 `noBackupFilesDir/home`，配置和工作区分别在其下的 `.pi/agent` 和 `workspace`。首次创建工作区时写入 `示例.txt`，更新应用不覆盖工作区。`TMPDIR` 指向 `cacheDir`。

启动应用后，WebView 从 `https://appassets.androidplatform.net/` 读取 APK 内的共享 GUI。`window.opiEngine` 只接受该源主框架的消息。WebView 禁止网络加载，外链交给系统处理。当前支持文本预览，不提供 `/api/file` 媒体通路。

页面发出 `{ kind: "connect", channel }`，宿主用 `{ channel, message }` 回传消息。页面只处理当前连接的消息，收到 `ready` 后订阅引擎，处理首帧握手后才可提交请求。引擎进程退出时，`disconnected` 结束待处理请求。点击「重新连接」在新进程启动引擎，可从历史列表打开已保存的会话。未完成的任务不会继续，未确认的操作可能已执行，应用不会自动重发。

APK 声明 `android.permission.INTERNET`，由 `:engine` 中的 Node 请求模型服务。在「菜单 → 设置 → 模型服务」中添加服务和模型，保存后回到菜单点击「重载资源」。从输入框选择模型并发送消息。生成期间点击「暂停」，再点「停止」可立即中断。模型配置、凭据和会话保存在手机应用的私有目录，不读取电脑上的 `~/.pi`。

工作区文件沿用[现有审批规则](../harness/tools/approval.md)，普通文件写入默认允许。如需确认 `write`，在「设置 → 权限审批 → 默认权限」将「写入文件」改为「询问」并保存。审批时先核对目标路径和正文，再选择「拒绝」或「允许一次」。对话结束后，从「菜单 → 文件」打开已写入的文本。`edit` 由「编辑文件」单独控制。

使用系统 JDK、Gradle、CMake、Ninja 和 Bun。`./gradlew` 直接调用 `PATH` 中的 `gradle`，未设置 `ANDROID_HOME` 时使用 Arch Linux 的 `/opt/android-sdk`。构建选取 SDK 内已安装的最新正式版 Platform、Build Tools 和 NDK，不下载 Gradle 发行包或 SDK 组件。`compileSdk` 跟随 Platform，`targetSdk` 取其主 API 级别，手机最低 API 为 26。Gradle 从 Maven 解析最新正式版 Android Gradle 插件和 AndroidX 依赖。

安装 [nodejs-mobile Android full](https://github.com/digidem/nodejs-mobile/releases/latest)，保留同一发行包的 `include/node` 和 `bin/arm64-v8a/libnode.so`。可用 `NODEJS_MOBILE_DIR` 指定安装根目录，否则依次查找 `/opt/nodejs-mobile-android`、`/usr/share/nodejs-mobile-android` 和 `~/.local/share/nodejs-mobile-android`。

从仓库根目录运行 `bun run build:android`。该命令调用 `android/gradlew :app:assembleDebug`，由 Gradle 串联引擎、`buildGui()` 和 APK 打包，再复制调试包到 `dist/android/opi.apk`。构建不读取开发机的 `.pi`。安装用 `adb install -r dist/android/opi.apk`。

```bash
bun run build:android
apk=dist/android/opi.apk
zipalign -c -P 16 -v 4 "$apk"
libs=$(mktemp -d)
unzip -q "$apk" 'lib/*/*.so' -d "$libs"
LC_ALL=C readelf -hlW "$libs"/lib/*/*.so | grep -E 'File:|AArch64|LOAD'
rm -r "$libs"
```

确认 APK 只有 `arm64-v8a` 的 `libnode.so`、`libopi.so` 和 `libc++_shared.so`，每个 `LOAD` 段的对齐值至少为 `0x4000`。`zipalign` 检查 APK 内偏移，不代替 ELF 检查或真机验证。

`probe` 使用独立包名 `dev.opi.android.probe`，仅该构建携带测试脚本和缺库测试服务。没有设备时可先编译测试包。上机前只连接一台已授权的隔离 ARM64 设备。以下命令在 `android/` 中运行：

```bash
./gradlew :app:assembleProbe :app:assembleProbeAndroidTest
adb devices -l
adb shell getprop ro.product.cpu.abilist
adb shell getprop ro.build.version.sdk
adb shell getconf PAGE_SIZE
./gradlew :app:connectedProbeAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=dev.opi.android.EngineServiceTest
adb logcat -d -s opi-test:I
```

仪器测试检查跨进程中文大消息、重绑读回、私有目录、随包资源、Worker、WASM 和加载失败。`opi-test` 日志记录设备 API、页大小、架构和 Node 版本。

要离线验证真实 GUI 与引擎，在 `android/` 中换用不带联网权限的独立测试包 `dev.opi.android.workspace`。测试要求 API 31 以上、支持文档启动脚本的 WebView 和已授权的 ARM64 设备。测试将 WebView 绘制到不接收焦点的私有虚拟显示器，不启动前台 Activity，不更改设备网络。测试覆盖无模型启动、设置、连续切换会话、页面可见性、文本预览、返回操作和异源页面隔离。输入法测试注入窗口遮挡高度，不会实际唤起系统键盘。

`WorkspaceTest#rotationAndRebind` 需要 API 36 以上。测试切换会话后旋转虚拟显示器，重建 WebView，核对会话标识和引擎进程号。`WorkspaceTest#restartDuringQuery` 在读取文件期间结束测试包的 `:engine` 进程，验证断开提示、手动重连和再次预览。

```bash
./gradlew -PtestBuildType=workspace :app:connectedWorkspaceAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=dev.opi.android.WorkspaceTest
```

### Android 对话测试

在仓库根目录运行以下命令。第一条在临时目录中用系统 Node 测试引擎包。第二条还需要 Node 22.19 以上、`adb` 和一台满足上述 WebView 测试条件的设备。

```bash
bun run test tests/android/engine.test.ts
bun run test:android
```

`test:android` 安装独立包 `dev.opi.android.conversation` 及其仪器测试包。脚本用 `adb reverse` 将手机的临时端口转发到电脑回环地址上的模拟模型服务。GUI 和引擎仍走应用内通道。测试关闭更新检查和模型自动重试，核对每次发送和工具调用对应的请求。脚本退出时移除本次转发并卸载本次安装的测试包及其数据。无需真实密钥，不启动前台 Activity。

三个阶段共用测试包的私有目录。脚本在相邻阶段之间强制停止测试包：

1. 通过共享设置表单配置模型和写入审批，在中文流式回复期间重建 WebView，验证回复、停止、断线错误和恢复后发送。
2. 单独终止引擎进程，手动重连，从历史列表打开先前的会话，继续对话并核对发给模型的上下文。
3. 在没有 Bash 的设备上验证工具错误。模拟模型收到从 `输入.txt` 读出的随机标记后请求写入 `结果.txt`。拒绝后文件不存在。再次请求时隐藏并恢复页面。允许一次后，测试统计目标文件的写入次数，验证文件树自动刷新，并逐字比较预览和磁盘正文。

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
