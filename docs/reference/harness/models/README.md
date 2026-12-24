# 模型

opi 使用 [`WorkspaceModels`](../../../../src/harness/models/workspace-models.ts) 管理模型目录和凭据，通过 `pi-ai` 发送请求。GUI 提供[模型服务编辑器](../../../../src/gui/frontend/features/models/services/)。

[配置与认证](configuration.md) · [配置示例](examples.md) · [思考传递方式](thinking.md) · [请求体处理](payload.md) · [套餐用量与 API 余额](usage.md) · [模型排障](troubleshooting.md)

## 自定义服务

服务配置使用 `~/.pi/agent/models.json`。可定义服务和模型，也可覆盖内置目录。协议由 `pi-ai` 提供，配置自定义服务无需提供方插件。恢复会话时按分支记录的提供方和模型 ID 选择模型。

```json
{
  "providers": {
    "local": {
      "baseUrl": "http://127.0.0.1:8000/v1",
      "api": "openai-completions",
      "apiKey": "local",
      "models": [{ "id": "model-id" }]
    }
  }
}
```

GUI“设置 → 模型服务”可以编辑同一文件。输入或选择模型 ID 后点击“添加”，在展开的模型表单中选择聊天、图片或分类。表单只编辑 `models` 中的定义。不同类型可以使用同一 ID。候选查询按 API 自动选择地址、认证和分页方式，结合 SDK 目录补充图片和分类模型。保存后重载当前会话生效。

| API | 列表查询 |
| --- | --- |
| OpenAI Chat Completions、Responses、Mistral | `<baseUrl>/models` |
| Anthropic Messages | `<baseUrl>/v1/models`，已有 `/v1` 时不重复添加 |
| Google Gemini | `<baseUrl>/models`，地址须包含版本路径，例如 `/v1beta` |
| 其他协议或混合连接 | 本地模型目录，不触发刷新 |

Google 候选过滤不支持 `generateContent` 的模型，并移除资源名的 `models/` 前缀。其他模型 ID 原样保留。

进入模型服务页或保存服务后，设置页按已保存的配置检测连接。点击状态标记可重新检测，悬浮查看耗时、检测时间或失败原因，不定时轮询或发送生成请求。“已连接”仅表示最近一次成功读取模型列表，不保证具体模型能生成或余额充足。仅能读取 SDK 目录时显示“SDK 目录”，不将其视为连接验证成功。没有列表接口或目录的服务显示“无法验证”，仍可手动添加模型。

未选择会话时显示“未检测”。新增服务或修改连接配置后显示“待保存”。点击“获取模型”可直接检测草稿并获取候选。可以先保存服务，从自动获取的候选中添加模型，也可以将服务和模型一起保存。手动重载一次后生效。

仓库示例见 [`models.example.jsonc`](../../../../configs/models.example.jsonc)。

## 选择与思考等级

恢复会话优先使用分支记录。新会话先选已配置凭据的默认模型，再按常用列表顺序选择第一个可用模型，最后按 SDK 目录顺序选择第一个可用聊天模型。

登录后若当前没有模型，优先选择刚登录的服务推荐的可用聊天模型。没有推荐或推荐不可用时，选择该服务的第一个可用聊天模型。

常用列表允许不包含默认模型。在聊天界面的模型面板中，点击“设为默认”保存当前模型和思考等级，点击“保存常用模型”保存常用列表及其顺序。

分支内按模型记忆思考等级。没有记录时，先取 `models.json` 中该模型或覆盖项的 `defaultThinkingLevel`，再取全局默认值，缺省为 `medium`。最终等级受模型能力限制。

默认提供商、模型、思考等级和常用列表保存在 `configs/model.jsonc`。请将等级写入模型服务的“默认思考等级”，常用列表只填模型标识或匹配模式。配置文件不会自动改写。

启动时先读本地缓存。启动后和打开模型管理时按缓存时效更新目录。登录后刷新对应服务。设置 `PI_OFFLINE` 可关闭目录联网刷新。

llama.cpp 可按[自定义服务示例](examples.md)填写兼容地址、凭据和模型 ID。没有内置登录或自动发现。服务端路由返回的实际模型用于[会话统计](../stats.md)，工具和摘要用量单列。

图片生成与分类属于独立模型类型，通过 [Codemode 的 `models` API](../tools/codemode-scripts.md#models) 调用。

## 请求档位

GUI 在输入框底部选择档位，TUI 使用以下命令：

```text
/codex-speed normal|fast|ultrafast
```

适用于 `openai` 和 `openai-codex`。选择保存在当前会话分支，恢复与分支切换时同步。

| 档位 | 请求 |
| --- | --- |
| normal | OpenAI 设置 `service_tier: "default"`，Codex 省略字段 |
| fast | `service_tier: "priority"` |
| ultrafast | `service_tier: "ultrafast"` |

加速可能增加费用或套餐消耗，可用性取决于模型和账号。界面显示请求档位，实际服务由提供方决定。

## 源码

[模型配置](../../../../src/harness/models/config/) · [模型选择与思考偏好](../../../../src/harness/models/selection/) · [请求档位](../../../../src/harness/models/codex-speed/)
