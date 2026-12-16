# Desktop

[Electron 主进程](../../src/desktop/main.ts) 管理窗口、菜单、原生通知和文件对话框。[后台进程](../../src/desktop/backend/gui.ts) 在 Electron Utility Process 中运行[交互宿主](host/README.md)。

## 窗口与后台进程

渲染进程启用沙箱和上下文隔离，关闭 Node 集成。[预加载脚本](../../src/desktop/bridge/preload.ts) 通过 `window.opi` 暴露桌面接口。主进程经 IPC 接收操作和查询，转交后台进程，再把[状态帧](gui/architecture.md#连接)送回窗口。

窗口从 [`opi://app/`](../../src/desktop/bridge/protocol.ts) 加载界面和文件预览。桌面窗口本身无需监听网络端口。启用 [`desktop_web`](gui/configuration.md) 后，后台进程另开 [HTTP 服务](web.md)，浏览器和窗口分别选择会话。监听失败时桌面窗口仍可使用。

## 打开与退出

[启动处理](../../src/desktop/app/launch.ts) 将命令行参数、系统打开文件事件和 `opi-desktop://` 链接排队，后台就绪后依次打开工作区或会话。再次启动会把请求交给已有实例。参数和链接格式见 [Desktop 系统集成](../guides/gui.md#desktop-系统集成)。

[退出时](../../src/desktop/app/shutdown.ts) 若仍有会话在运行，主进程会先请求确认。确认后关闭 Web 服务和宿主，等待[诊断日志](gui/diagnostics.md)写入完成再退出。
