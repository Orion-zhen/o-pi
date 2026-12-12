# Pi 上游跟进与会话兼容

opi 独立维护运行时，按需移植 [Pi 上游](https://github.com/earendil-works/pi) 的功能和修复。每次审查都要检查 JSONL 会话兼容性。

## 审查上游更新

以源码差异确定审查范围。CHANGELOG 和[发布说明](https://github.com/earendil-works/pi/releases)仅供参考，未列出的行为变化也要审查。

1. 比较上次完整审查的标签与目标标签。未指定目标时，使用最新稳定版。仅升级依赖时，从当前依赖版本开始比较。
2. 获取完整的变更文件清单，逐项检查 `packages/coding-agent/` 和 opi 所用 Pi 依赖的相关源码及测试差异。必要时沿调用链核对默认值、执行顺序和错误处理。
3. 单独检查 `packages/coding-agent/src/core/` 下的会话管理、消息和压缩逻辑，以及 `pi-ai` 和 `pi-agent-core` 的消息类型。即使文件头版本未变，也要核对条目字段、迁移和回放行为。
4. 对照 [opi 运行时](runtime/README.md) 确认影响。优先处理会话不兼容、数据丢失和可复现的错误。跳过仅影响 TUI、CLI、外部扩展、包管理和对外 RPC 的改动。
5. 按[依赖升级](../../package.json)和源码移植两类列出候选项，注明上游提交、影响和验证方法。移植源码时保留来源、版权和许可声明。
6. 完整审查后更新审查标签，记录尚未处理的兼容问题。若差异清单被截断或只审查了部分模块，列出未覆盖范围，保留原审查标签。双向验证通过后，单独记录 Pi 版本和对应的 opi 提交。

## JSONL 兼容约定

Pi 和 opi 应能先后打开同一份会话文件，在指定分支原地续聊。每次切换前关闭当前会话，不支持两个进程同时写入同一文件。

- 沿用 Pi 的会话目录规则、文件头、条目类型和消息角色。续写时保留会话 ID、历史条目、兄弟分支及未知字段。
- 按 `id` 和 `parentId` 回放分支。保持工具调用与结果配对，保留模型、思考等级、压缩边界、系统快照和上下文编辑的语义。
- 新增 opi 私有状态使用 `custom` 条目，`customType` 以 `opi.` 开头。需要进入模型上下文的自定义消息使用 `custom_message`。修改已有消息对上下文的贡献时优先使用 `context_edit`。
- 遇到尚未支持的格式版本，先核对上游迁移规则，确认兼容后再续写。

## 验证

修改[会话存储与回放](../../src/harness/session/history/)后，运行定向测试。

```bash
bun run test tests/harness/session/history tests/gui/host/projection/history-projection.test.ts \
  tests/harness/context/system-prompt/session.test.ts
```

[双向续聊测试](../../tests/harness/session/history/pi-compat.test.ts)使用临时用户目录、合成会话和本地模拟模型服务。常规测试跳过这组用例，构建和运行 opi 无需加载该包。

```bash
bun run test:pi
```

测试分别按 `Pi → opi → Pi` 和 `opi → Pi → opi` 续写同一文件。中间一端从历史节点分支，调用 `read`、编辑上下文并压缩。原端重开后检查分支引用、压缩边界和系统快照，再从下一轮模型请求核对摘要、保留消息、编辑结果和工具调用配对。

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
