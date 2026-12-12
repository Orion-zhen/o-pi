# Pi 上游跟进与兼容性验证

opi 独立维护运行时，按需移植 [Pi 上游](https://github.com/earendil-works/pi) 的功能和修复。每次审查都要验证共享配置、凭据、项目信任、模型缓存和 JSONL 会话的兼容性。

## 审查上游更新

以源码差异确定审查范围。CHANGELOG 和[发布说明](https://github.com/earendil-works/pi/releases)仅供参考，未列出的行为变化也要审查。

1. 比较上次完整审查的标签与目标标签。未指定目标时，使用最新稳定版。仅升级依赖时，从当前依赖版本开始比较。
2. 获取完整的变更文件清单，逐项检查 `packages/coding-agent/` 和 opi 所用 Pi 依赖的相关源码及测试差异。必要时沿调用链核对默认值、执行顺序和错误处理。
3. 核对 `packages/coding-agent/src/` 下 `core/` 和 `extensions/mcp/` 中共享文件的路径、字段、默认值、合并顺序和迁移规则。会话还要检查消息、压缩、回放逻辑及 `pi-ai` 和 `pi-agent-core` 的消息类型，即使文件头版本未变。
4. 对照 [opi 运行时](runtime/README.md) 确认影响。优先处理共享文件不兼容、数据丢失和可复现的错误。跳过不影响共享文件且仅涉及 TUI、CLI、外部扩展、包管理或对外 RPC 的改动。
5. 按[依赖升级](../../package.json)和源码移植两类列出候选项，注明上游提交、影响和验证方法。移植源码时保留来源、版权和许可声明。
6. 完整审查后更新审查标签，记录尚未处理的兼容问题。若差异清单被截断或只审查了部分模块，列出未覆盖范围，保留原审查标签。双向验证通过后，单独记录 Pi 版本和对应的 opi 提交。

## 共享文件兼容约定

Pi 和 opi 使用同一用户目录，默认是 `~/.pi/agent/`。双方应能读取对方保存的文件，按相同规则解释共享字段。修改一项时保留无关条目、未知字段和未展开的密钥引用。私有扩展不要求另一端实现，但不能妨碍另一端加载共享内容。

| 文件 | 验证内容 |
| --- | --- |
| `models.json` | 模型定义、覆盖项、认证优先级、请求头、opi 扩展和保存后的重载 |
| `mcp.json`、项目 `.pi/mcp.json` | 本地与 HTTP 服务、认证、工具暴露规则、项目信任和同名覆盖 |
| `auth.json` | API 密钥引用、OAuth 凭据轮换和删除 |
| `mcp-auth.json` | 旧 URL 键迁移、同地址多账号隔离、令牌更新和注销 |
| `trust.json` | 父目录信任继承、子目录拒绝和撤销 |
| `models-store.json` | 一端刷新模型目录后，另一端离线恢复 |

opi 不读写 Pi 的 `settings.json`。opi 专用配置放在 `configs/`，详见[配置分层](workspace/configuration.md)。

## JSONL 兼容约定

Pi 和 opi 应能先后打开同一份会话文件，在指定分支原地续聊。每次切换前关闭当前会话，不支持两个进程同时写入同一文件。

- 沿用 Pi 的会话目录规则、文件头、条目类型和消息角色。续写时保留会话 ID、历史条目、兄弟分支及未知字段。
- 按 `id` 和 `parentId` 回放分支。保持工具调用与结果配对，保留模型、思考等级、压缩边界、系统快照和上下文编辑的语义。
- 新增 opi 私有状态使用 `custom` 条目，`customType` 以 `opi.` 开头。需要进入模型上下文的自定义消息使用 `custom_message`。修改已有消息对上下文的贡献时优先使用 `context_edit`。
- 遇到尚未支持的格式版本，先核对上游迁移规则，确认兼容后再续写。

## 验证

审查 Pi 上游、升级 Pi 依赖或修改共享文件的读写与回放时，运行[兼容性测试套件](../../tests/pi/)。新增共享文件或改变共享字段语义时，同步补充用例。

```bash
bun run test:pi
```

套件使用已安装的 `@earendil-works/pi-coding-agent` 和 opi 读写同一份临时文件。每个用例使用独立的用户目录、工作区和模拟数据。常规 `bun run test` 排除该目录，构建和运行 opi 无需加载 Pi 测试依赖。

[会话测试](../../tests/pi/sessions.test.ts)分别按 `Pi → opi → Pi` 和 `opi → Pi → opi` 续写同一文件。中间一端从历史节点分支，调用 `read`、编辑上下文并压缩。原端重开后检查分支引用、压缩边界和系统快照，再从下一轮模型请求核对摘要、保留消息、编辑结果和工具调用配对。

修改[会话存储与回放](../../src/harness/session/history/)后，另运行定向测试。

```bash
bun run test tests/harness/session/history tests/harness/runtime/presentation/projection/history.test.ts \
  tests/harness/context/system-prompt/session.test.ts
```

## Pi 源码许可

[Pi v1.10.0](https://github.com/earendil-works/pi/blob/v1.10.0/LICENSE)

```text
MIT License

Copyright (c) 2026 Earendil Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
