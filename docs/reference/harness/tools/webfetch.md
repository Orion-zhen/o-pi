# webfetch

```ts
webfetch({
  url: string,
  mode?: "readable" | "source" | "image",
  pages?: string,
  find?: string,
  offset?: number,
})
```

## 模式

| 模式 | 返回内容 |
| --- | --- |
| `readable` | HTML 正文转 Markdown，其他文本按类型解码，PDF 提取文本 |
| `source` | 解码后的响应源码文本 |
| `image` | 图片直链、网页主图或 PDF 页面图片 |

`image` 不接受 `find` 和 `offset`。`source` 始终读取原始响应，不执行脚本。

## 网页脚本

`readable` 和 `image` 只在 HTML 包含可执行的内联脚本或允许加载的同源脚本时，才启动独立线程中的 QuickJS 沙箱。渲染完成后，从最终 DOM 定位锚点、提取正文和选择主图。

- 支持内联脚本、同源外部脚本、ES 模块、基本 DOM 操作、页面就绪事件和定时回调。
- `fetch` 和 `XMLHttpRequest` 只支持同源 GET。脚本和数据请求按最终页面地址解析，重定向也限同源。宿主按[网络与 Cookie 规则](web.md#网络配置)发送请求，不向脚本提供 Cookie 文件、宿主文件或其他工具。
- 每页最多发起 8 次资源读取，共用 4 MiB 下载额度。若 `webfetch.limits.response_bytes` 更小，采用较小值。
- 渲染阶段单独计时，超时由 `webfetch.timeout_seconds` 设置，默认 30 秒。
- `web-tools.jsonc` 中的 `webfetch.limits.render_memory_mib` 设置每个 QuickJS 渲染沙箱的内存上限，默认 256 MiB。

沙箱不计算布局，不模拟滚动或点击。依赖跨源资源、浏览器专有 API 或登录验证的内容仍可能缺失。

## 结果与续读

```xml
<webfetch kind="article" next="4200">
Page content.
</webfetch>
```

`offset` 从 0 开始，按转换后文本的 UTF-16 位置切片。字符预算来自 `webfetch.limits.default_output_chars`。继续读取时保留 URL、模式、页范围和查找词，并把 `next` 原样传回 `offset`。

`partial` 表示检测到的内容遗漏，例如 iframe、客户端空壳、未解析声明、主图失败或视频本体。文本续读用 `next` 表示，与内容遗漏分开。

`details.scope` 为 `static_response` 或 `rendered`，后者表示经过脚本渲染，不保证内容完整。`details` 还包含页面类型、正文来源、范围和遗漏。只在发生跳转时显示不同的最终 URL。

## 临时文件

`file` 是工作区所在机器上的绝对路径，可直接传给 `read`。

- PDF 保存完整原文件，即使只读取指定页或查看页面图片。
- 图片保存下载的原图。随正文返回的网页主图路径记在 `image`。
- 其他内容仅在转换后的文本超过 `default_output_chars`（默认 20,000）时保存。保存当前模式和锚点选区的完整文本，不受 `find` 和 `offset` 影响。

文件位于 `<tmp>/o-pi/webfetch/<session-id>/`。相同内容复用路径，内容变化后另存。会话关闭不删除文件，长期保留请复制到其他目录。

## 页内查找

```ts
webfetch({ url: "https://example.com/docs#authentication", find: "token" })
```

`find` 是 1–512 字符的字面子串，忽略大小写。readable 搜索提取后的文本，source 搜索源码，PDF 搜索文本层。HTML 锚点和 PDF 页范围先限定选区。

每个片段标记 `[start-end]`，左闭右开，使用 UTF-16 坐标。`matches` 是本次返回片段的命中数。`next` 指向下一处未完整返回的命中，保留相同 `find` 继续查询。

`find_max_passages` 默认 8。邻近命中合并，片段共享输出预算。需要扩读某个片段时去掉 `find`，将片段起点作为 `offset`。

## HTML 锚点

`readable` 和 `image` 支持 URL fragment，按 HTML 的 `id` 或 `<a name>` 定位。

标题选区包含子章节，直到下一个同级或更高层级标题。其他元素读取自身子树。正文清理和链接绝对化仍生效。找不到目标时返回 `ANCHOR_NOT_FOUND`，可去掉 fragment 读取整页。

## PDF

PDF 按 MIME 或文件签名识别。`pages` 使用从 1 开始的物理页码，支持 `N`、`N-M`、`N-` 和逗号组合。默认选择全部页，范围先排序合并，再应用处理上限。

- 文本模式每次最多 500 页、500 万 UTF-16 字符。
- 图片模式每次最多 20 页，后续范围通过 `next_pages` 返回。
- 渲染最长边为 2000 像素，会话再按模型图片配置处理。
- 文本结果带 `[page N]`，无文本层时可改用图片模式。
- 加密和损坏文档返回解析错误。

```ts
webfetch({ url: "https://example.com/report.pdf", pages: "12-14" })
webfetch({ url: "https://example.com/report.pdf", mode: "image", pages: "13" })
```

## 图片

`webfetch.media.mode` 控制图片输出：

| 值 | 行为 |
| --- | --- |
| `auto` | 默认值，显式 image 模式返回图片 |
| `on` | 普通 readable 也可返回图片直链和网页主图 |
| `off` | 关闭图片输出 |

显式图片请求要求模型支持图片。网页最多选择一张主图，来源包括正文、poster、Open Graph、Twitter Card 和 JSON-LD。实际类型按响应字节识别，下载遵循相同网络与 Cookie 检查。

视频和音频页面返回静态文字及可能存在的主图，并标记媒体本体遗漏。

## 提取与缓存

HTML 提取结合语义节点、Readability、JSON-LD 和 body 候选。按正文质量选择结果，清理后转为 Markdown。声明式延迟片段支持 `template[for]`、`template[shadowrootmode]` 和 `noscript`，处理数量与嵌套深度受限。

文本快照最多 32 项、64 MiB，写入后有效期 10 分钟。显式 `offset`、`find`、`pages` 或 image 模式可以复用快照，普通首次读取重新请求。PDF 缓存原始字节和逐页文本，解析器与渲染图片在处理后释放。

网络与认证规则见[网络配置](web.md#网络配置)。常见错误包括 `INVALID_URL`、`BLOCKED_ADDRESS`、`HTTP_ERROR`、`RESPONSE_TOO_LARGE`、`CONVERSION_FAILED`、`TIMEOUT` 和 `ABORTED`。
