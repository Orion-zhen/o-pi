# 性能基准

```bash
bun run bench
bun run bench --quick
bun run bench --suites=lazy
```

默认采样 7 次，quick 为 3 次。lazy 默认预热 2 次，quick 预热 1 次。

## 套件

| 套件 | 测量 |
| --- | --- |
| lazy | 分词器加载、首次计数和缓存命中 |
| file-tools | 模块导入、注册和首次 find |
| file-search | 首次、后续、并发和宽范围搜索 |
| code-index | 语法解析、批处理、worker 和内存 |
| web-tools | 注册、调用、HTML 转换和内存 |

内置基准使用本地数据和模拟网页响应。file-tools 与 web-tools 预热 2 次，file-search 与 code-index 预热 1 次，专项套件至少采样 3 次。

## 参数

```text
--quick
--runs=N
--warmups=N
--suites=LIST
--json=PATH
--plugin=PATH
--help
```

warmups 控制 lazy，默认 min(2, runs)。JSON 只保存返回结构化结果的套件，专项脚本表格由各进程输出。

外部套件通过 default、suite 或 suites 导出 `{ id, execute }` 或其数组，ID 需唯一。

## 排序

```bash
bun scripts/bench-file-tools-ranking.mjs --runs=15
```

独立 CPU 基准使用 1000、5000 和 20000 个候选，测量 find 的有界 fzf Top-50 与 grep 的排序、Top-32 选择。默认预热 3 次，同时验证稳定性和层级边界。

## 比较

统计采用最近秩 P50、P95，并记录最小值，汇总表还可包含最大值。多数套件每次采样启动新进程，文件系统已预热。

```bash
bun run bench --runs=9 --suites=lazy --json=bench-before.json
```

修改后在相同负载、依赖版本和场景下输出另一份结果。少于 7 次采样的 P95 用于冒烟检查。CPU 调频、索引任务和依赖升级会影响结果。

实现入口为 `scripts/benchmark/registry.mjs`、`runtime.mjs` 和 `stats.mjs`，专项进程位于 `scripts/workers/`。
