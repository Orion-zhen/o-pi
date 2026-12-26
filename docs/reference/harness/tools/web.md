# 网页工具

| 工具 | 用途 |
| --- | --- |
| [websearch](websearch.md) | 查询公开网页索引，返回标题、URL 和摘要 |
| [webfetch](webfetch.md) | 读取 HTTP(S) 网页、文本、图片和 PDF |

默认配置见 [`web-tools.jsonc`](../../../../configs/defaults/web-tools.jsonc)，用户覆盖为 `~/.pi/agent/configs/web-tools.jsonc`。字段由 [`web-tools.schema.json`](../../../../configs/schemas/web-tools.schema.json) 校验。

`websearch` 和 `webfetch` 共用 `web-tools.jsonc` 的 [`network` 配置](#网络配置)。搜索分组、引擎和条数见 [websearch](websearch.md)。

## 生命周期

注册阶段只加载工具定义。首次调用延迟创建对应能力，搜索与抓取分别加载提供方、内容转换和 Cookie 模块。同一网络配置共用安全调度器。

配置按文件指纹缓存，每次调用取得独立副本。变更在后续调用生效，已经开始的请求使用原配置。运行时加载失败后，下次调用可以重试。

`source`、JSON、XML 和纯文本采用轻量转换路径，HTML 正文读取才加载 DOM、Readability 和 Turndown。PDF 使用共享媒体模块。

## 结果

模型接收紧凑文本与原生图片块。结构化状态、提供方、范围、遗漏和诊断保存在 `details`。网页内容按不可信数据处理。

`webfetch` 的 `partial` 表示已检测到内容遗漏，`next` 表示尚有文本可续读。两者含义见 [webfetch](webfetch.md#结果与续读)。

## 网络配置

### 代理

```json
{
  "network": {
    "proxy": {
      "enabled": true,
      "http_proxy": "http://127.0.0.1:7890",
      "https_proxy": "http://127.0.0.1:7890",
      "socks5_proxy": ""
    }
  }
}
```

代理默认关闭，此时 Desktop 使用系统代理路由，其他模式直连。网页工具忽略 `HTTP_PROXY`、`HTTPS_PROXY` 等环境变量。启用后至少填写一个端点。

| 目标 | 选择顺序 |
| --- | --- |
| HTTP | `http_proxy`、`socks5_proxy`、`https_proxy` |
| HTTPS | `https_proxy`、`socks5_proxy`、`http_proxy` |

HTTP 代理接受 `http://` 或 `https://`，SOCKS5 接受 `socks5://`。端点只含 origin，可包含认证信息。SOCKS5 使用 Undici 的实验性实现。

### 地址检查

直连和代理都先在本地解析目标 DNS。没有回环或私网授权时，结果须全部为公网地址或配置允许的 fake-ip。通过代理时使用校验后的 IP，并保留 Host 和 TLS SNI。

`network.fake_ip_ranges` 只接受 `198.18.0.0/15` 内的子网，用于域名解析结果。URL 直接填写该地址仍会被拒绝。

网络层解析 `webfetch` 的初始目标并判定网络范围，[审批模块](approval.md)按该范围匹配规则。直连 `127.0.0.0/8`、`[::1]`，或只解析到回环地址的 `localhost`、`*.localhost`，默认无需确认。通过代理访问回环或通过普通域名访问回环，仍按私网审批。

放行的回环和私网请求只授权完整 origin 和当次解析地址。每次调用重新解析，重定向与主图下载各自检查。关闭审批模块后，工具仍执行地址检查。

`websearch` 的 endpoint 只允许公网目标，3xx 作为错误处理。

### Cookie

`webfetch` 默认从当前 Pi 配置目录读取 `cookies.txt`。文件采用 Netscape/Mozilla 格式。Unix 下限制权限：

```bash
chmod 600 ~/.pi/agent/cookies.txt
```

发送 Cookie 需满足：

1. `webfetch.cookies.enabled` 为 true。
2. 目标主机未命中 `webfetch.cookies.blacklist` 黑名单。
3. Cookie 自身的 domain、path、secure 和 expiry 匹配。

`example.com` 匹配该主机，`*.example.com` 匹配子域名。

默认启用 Cookie，黑名单为空。每次请求（包括重定向）自动附带匹配的 Cookie，不询问确认。文件不存在或没有匹配的 Cookie 时不附带。

响应的 `Set-Cookie` 只更新内存 CookieJar。Cookie 名称和值不会进入模型结果和错误展示。

## 测量

```bash
bun scripts/bench-web-tools.mjs --runs=7
```

基准覆盖模块加载、首次与后续调用、HTML 转换和内存，使用本地模拟响应。统一测量方法见[性能基准](../../development/benchmark.md)。

[网页工具](../../../../src/harness/tools/web/)的注册入口为 [`register.ts`](../../../../src/harness/tools/web/register.ts)。
