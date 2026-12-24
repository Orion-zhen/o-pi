# GUI 配置

默认文件为 [`configs/defaults/gui.jsonc`](../../../configs/defaults/gui.jsonc)，用户文件为 `~/.pi/agent/configs/gui.jsonc`。用户目录跟随 `PI_CODING_AGENT_DIR`。GUI 配置使用默认层和用户层。

## 编辑与保存

| 分组 | 设置页 |
| --- | --- |
| 使用偏好 | 界面外观、对话交互、消息通知、桌面应用 |
| 模型配置 | 模型服务、模型偏好、子代理 |
| 开发环境 | 工具调用、文件处理、网络访问、项目资源、权限审批 |
| 系统管理 | 服务集成、SSH 配置、存储管理、关于 opi |

“关于 opi”用 Git Commit ID 和构建时间标识当前构建。时间按查看设备的本地时区显示，精确到秒。Pi SDK 的各个包单独列出，其余直接运行依赖可展开“其他依赖”查看。所有包均显示构建时实际安装的版本。

表单修改保存在草稿中。切换分类保留草稿，统一点击“保存”写文件。“放弃”撤销草稿，重置操作删除相应覆盖项。表单保留 JSONC 注释，保存时校验字段并检查外部修改。

模块字段的控件类型和约束来自校验 schema。选项按 schema 顺序显示，普通枚举直接显示原值，带标题的选项显示 `oneOf` 中的 `title` 并保存 `const`。思考等级还会按所选模型的能力筛选。源码校验失败时保留原文并阻止保存。模块配置的 JSONC 语法有误或字段不符合 schema 时，须先修复才能切回表单。字段符合 schema 但搜索引擎分组不完整时，可切回表单重置分组。

“子代理 → 代理预设”编辑[子代理定义](../harness/tools/subagent.md#定义)。新建时在 Pi 配置目录的 `agents/` 下以预设名称生成 `.md` 文件。两个目录的预设都可编辑和删除，操作针对原文件，修改名称不改文件名。删除 `.pi` 中的同名预设后，`~/.agents/agents/` 中的预设生效。展开预设后点击文件名切换到 Markdown 源码。格式错误的文件可在源码中修复。表单修改无法写成 YAML 时，编辑器提示原因并保留修改前的草稿。符号链接只读。删除操作在点击“保存”后生效。

“网络访问”按[网页工具](../harness/tools/web.md)的规则校验。启用代理后至少填写一个代理地址。搜索引擎必须各出现一次，重置分组会恢复默认分组和顺序，保留其他字段的修改。

主题色和材质控件提供预览。滑块释放、HEX 确认和输入失焦将值提交到草稿，仍需点击设置页“保存”。

外观和交互保存后应用到连接同一宿主的页面。桌面 Web 监听配置重启后生效。模块配置在下一次读取时生效，已经加载的组件可能需要点击“重载资源”或重启。

“对话交互 → 消息队列”中，“逐条发送”每次取出一条消息，“一次发送全部”每次取出当前队列中的全部消息。

“对话交互 → 提示词缓存”的缓存保温可选 `off`、`streaming` 或 `idle`，保存到全局 `~/.pi/agent/configs/session.jsonc` 的 `cache_warming`，不写入 GUI 配置。

“消息通知 → [用量提示](../harness/integrations/notifications.md#用量提示)”可分别开启缓存未命中、缓存保温和摘要费用 Toast，展开“提示阈值”可调整触发条件和金额显示门槛。

## 基本字段

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `theme` | `"system"` | `system`、`light` 或 `dark` |
| `theme_color` | `"#007AFF"` | `#RRGGBB` 主题色 |
| `fonts.ui` | 见默认文件 | 界面字体链 |
| `fonts.code` | 见默认文件 | 代码字体链 |
| `font_sizes.ui` | `14` | 界面字号 |
| `font_sizes.chat` | `16` | 对话字号 |
| `font_sizes.code` | `14` | 代码字号 |
| `send_shortcut` | `"mod-enter"` | Ctrl/⌘+Enter 发送，也可设为 `enter` |
| `open_file_links_externally` | `false` | Desktop 使用系统默认应用打开聊天中的文件链接 |
| `prevent_sleep_while_running` | `false` | Desktop 执行任务时防止空闲睡眠，保存后立即生效 |
| `materials.enabled` | `true` | 页面磨砂材质 |
| `materials.desktop` | `true` | Desktop 窗口背景透明 |
| `desktop_web.enabled` | `false` | 启用桌面 Web 服务 |
| `desktop_web.host` | `"127.0.0.1"` | 监听地址 |
| `desktop_web.port` | `19198` | 0–65535，0 自动分配 |
| `session_cache.idle_limit` | `3` | 超时且可回收实例的保留数量 |
| `session_cache.idle_seconds` | `60` | 空闲门槛和扫描间隔，单位为秒 |

字号范围为 8–48，支持小数。选择 Enter 发送时，Shift+Enter 换行，Ctrl/⌘+Enter 仍可发送。输入法组字和补全优先处理键盘事件。

“桌面应用”中的“使用外部应用打开文件链接”在 Web 和 Desktop 均可设置，保存后仅对 Desktop 本地工作区生效。开启后，点击聊天中的本机文件链接会使用系统默认应用打开文件，包括工作区外的文件。关闭时、使用 Web 时或点击文件树时仍使用右侧预览。

`prevent_sleep_while_running` 仅在 Desktop 生效。执行或加载任务时阻止空闲睡眠，全部任务结束或等待输入时释放，不阻止显示器熄灭。用户主动睡眠、合盖或系统强制睡眠仍可能中断任务。唤醒只刷新系统代理和界面状态，不重放工具调用。

## 字体

每项是一个字体族名称，按数组顺序匹配：

```json
{
  "fonts": {
    "ui": ["Inter", "Noto Sans SC", "Apple Color Emoji"],
    "code": ["JetBrains Mono", "Noto Sans Mono CJK SC"]
  }
}
```

界面字体末尾追加 `system-ui, sans-serif`，代码字体末尾追加 `ui-monospace, monospace`。空数组使用系统默认。

“读取本机字体”由用户主动触发。Desktop 读取本机字体，Web 读取访问设备字体，需要浏览器支持、安全上下文和授权。也可以手动填写名称。

## 材质

每个区域可以覆盖浅色不透明度 `opacity`、深色不透明度 `dark_opacity`、模糊 `blur` 和饱和度 `saturation`。

| 区域 | 用途 | 浅色 % | 深色 % | 模糊 px | 饱和度 % |
| --- | --- | ---: | ---: | ---: | ---: |
| `canvas` | 聊天画布与输入器外围 | 88 | 92 | 32 | 100 |
| `sidebar` | 左栏 | 72 | 86 | 24 | 110 |
| `toolbar` | 顶栏 | 80 | 90 | 24 | 110 |
| `inspector` | 会话信息栏 | 86 | 90 | 24 | 110 |
| `composer` | 输入器 | 88 | 92 | 20 | 110 |
| `floating` | 菜单与浮层 | 86 | 86 | 24 | 110 |
| `dialog` | 弹窗 | 94 | 96 | 32 | 110 |
| `overlay` | 遮罩 | 32 | 32 | 4 | 100 |

不透明度范围 0–100，模糊 0–64，饱和度 0–200。100% 不透明表示完全遮住背景，100% 饱和度保留原色。

macOS 使用 vibrancy，Windows 11 22H2 起使用 Acrylic，Linux 的窗口背景模糊由桌面合成器提供。CSS 参数控制页面材质。

原生材质可与 CSS 背景滤镜叠加。菜单、弹窗和其他区域均按配置的不透明度、模糊及饱和度渲染。

系统减少透明度、增强对比度和强制颜色模式优先于材质配置。

## 客户端布局

侧栏、正文和文件区的拖拽尺寸保存到客户端本地状态。Desktop 与各浏览器分别保存。默认左栏占 20%，右栏占聊天工作区的 34%，正文最大宽度为 100ch，左栏会话区占可分配高度的 55%。

双击恢复对应尺寸，方向键微调，Home 或 Enter 重置，Esc 取消拖动。实际尺寸受窗口空间约束。

## 宿主设置

Desktop Web 的使用步骤见[远程访问](../../guides/remote-access.md)。实例回收规则见[会话](../host/README.md#实例回收)。`session_cache` 通过 JSON 编辑，保存后更新宿主策略。
