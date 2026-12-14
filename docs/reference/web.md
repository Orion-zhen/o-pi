# Web 服务

[`opi-web`](../../src/web/main.ts) 在同一进程中创建[交互宿主](host/README.md)和 [Web 服务](../../src/gui/backend/web-server.ts)。服务先开始监听，再打开初始工作区，浏览器可以在启动期间处理项目信任提示。

独立服务的[启动参数](../../src/web/args.ts)可用 `opi-web --help` 查看。默认监听 `0.0.0.0:19198`，同时指定 `--cert` 和 `--key` 可启用 HTTPS。[Desktop](desktop.md) 也能启动同一套服务，与桌面窗口共用宿主。服务免登录，监听范围和部署方式见[远程访问](../guides/remote-access.md)。

## 静态资源

构建时为文件名带内容哈希的脚本和样式生成 gzip 副本。服务按 `Accept-Encoding` 选择响应，并允许浏览器缓存这些资源一年。客户端拒绝所有可用编码时返回 `406`。入口 HTML 和 API 响应保持 `no-store`。

## 浏览器连接

| 接口 | 用途 |
| --- | --- |
| WebSocket `/api/events` | 为每个连接创建客户端，推送[状态与通知](gui/architecture.md#连接)，接收帧确认、页面焦点、通知投递标识、页面可见性和报告订阅 |
| POST `/api/action`、`/api/query` | 同源请求用 `X-Opi-Client` 指定客户端，用 `{ sessionId, value }` 提交[操作或查询](protocol.md) |
| `/api/file` | 按客户端标识和资源令牌读取工作区文件，支持 Range 请求 |
| GET `/health` | 监听成功即可返回 `ok`，会话可能仍在加载 |

断开 WebSocket 会释放该客户端，后台任务继续运行。[前端](../../src/gui/frontend/connection/connection.ts) 重连时携带服务实例和选中会话的标识。服务已重启时，页面停止重连并提示刷新。操作请求中断后不会自动重发，重新提交前应先检查会话状态。
