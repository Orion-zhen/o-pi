import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { GREP_RANKING_ALGORITHM } from "../../../../src/harness/file-tools/grep/ranking.ts";
import type { CallRecord, Resource, RunRecord } from "../../../../src/harness/telemetry/types.ts";
import { generateTelemetryReport } from "../../../../src/harness/telemetry/report/command.ts";
import { createLiveTelemetryReport } from "../../../../src/harness/telemetry/report/live.ts";
import { openScrollViewer } from "../../../../src/tui/components/scroll-viewer.ts";
import { renderLiveTelemetry } from "../../../../src/tui/views/telemetry-report/render-live.ts";
import type { DialogUI } from "../../../../src/tui/render.ts";
const show = ({ ui }: { ui: Pick<DialogUI, "custom"> }, data: Parameters<typeof renderLiveTelemetry>[0]) =>
	openScrollViewer(ui, { bodyRowsRatio: 0.8, fillBody: true, overlayOptions: {} }, (width, theme) => renderLiveTelemetry(data, width, theme));
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";
import { renderReport } from "../../../helpers/tui-dialog.ts";

const temp = useTempDir("o-pi-report-");
preserveEnv("HOME", "USERPROFILE");
const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1) + seconds * 1_000).toISOString();
const run: RunRecord = { type: "run", run_id: "run", at: at(0), session_id: "session", reason: "startup", cwd: "/work/R&D" };
const file = (value = "src/a.ts") => ({ kind: "file", value });
const region = (start_line: number, end_line: number, value = "src/a.ts") => ({ kind: "region", value, start_line, end_line });
function call(index: number, tool: string, extra: Partial<CallRecord> = {}): CallRecord {
	return { type: "call", run_id: run.run_id, call_id: `call-${index}`, call_index: index, tool, status: "success",
		at: at(index + 1), started_at: at(index), ended_at: at(index + 1), duration_ms: 100, output_chars: 10, output_lines: 1, ...extra };
}
const find = (index = 0, paths = ["src/a.ts"]) => call(index, "find", {
	candidates: paths.map((path, i) => ({ ...file(path), rank: i + 1, group: "primary", sources: ["fuzzy"] })),
});
const read = (index = 1, target: Resource = file()) => call(index, "read", { targets: [target] });
function grep(index: number, regions: Resource[], group: "verified" | "related" = "verified"): CallRecord {
	const verified = group === "verified" ? regions.length : 0;
	return call(index, "grep", { fields: { ranking_algorithm: GREP_RANKING_ALGORITHM, searched_file_count: Math.max(1, new Set(regions.map(r => r.value)).size),
		text_hit_count: verified, returned_match_count: regions.length, returned_related_candidate_count: regions.length - verified },
		...(regions.length > 0 && { candidates: regions.map((r, i) => ({ ...r, rank: i + 1, group, sources: [group === "verified" ? "text-literal" : "text-lexical"] })) }) });
}
const live = (calls: CallRecord[]) => createLiveTelemetryReport({ run_id: run.run_id, session_id: run.session_id,
	enabled: true, pending_calls: 0, records: [run, ...calls] });

describe("离线遥测报告", () => {
	it("按时间窗口读取 JSONL，跳过坏记录，输出 JSON 和转义后的 HTML", async () => {
		const inputDirectory = path.join(temp.path, "runs"), outputDirectory = path.join(temp.path, "report");
		await mkdir(inputDirectory);
		const instant = "2026-01-01T08:00:01+08:00";
		const executed = { ...read(0), at: instant, ended_at: instant, duration_ms: 20 };
		const blocked = { ...read(1), status: "error", duration_ms: undefined };
		await writeFile(path.join(inputDirectory, "run.jsonl"), [run, executed, blocked, read(2), { type: "call", run_id: run.run_id }]
			.map(record => JSON.stringify(record)).join("\n") + '\n{"type":');
		const { report } = await generateTelemetryReport({ inputDirectory, outputDirectory, query: { from: instant, to: at(2) } });
		expect(report.inventory).toMatchObject({ runs: 1, calls: 2 });
		expect(report.metadata).toMatchObject({ invalid_lines: 2, input_files: ["run.jsonl"] });
		expect(report.tools[0]).toMatchObject({ tool: "read", success_rate: { value: 0.5 }, duration_ms: { samples: 1, p50: 20 } });
		expect(JSON.parse(await readFile(path.join(outputDirectory, "report.json"), "utf8"))).toEqual(report);
		const html = await readFile(path.join(outputDirectory, "report.html"), "utf8");
		expect(html).toContain("/work/R&amp;D");
		expect(html).not.toContain(run.cwd);
	});

	it("跨运行筛选只纳入指定提交和工具，不把未知 Git 状态当作干净", async () => {
		const git = { root: run.cwd, commit: "a".repeat(40), dirty: false as const };
		await writeFile(path.join(temp.path, "local.jsonl"), [{ ...run, git }, find(), read()].map(record => JSON.stringify(record)).join("\n"));
		await writeFile(path.join(temp.path, "remote.jsonl"), [{ ...run, run_id: "remote" }, { ...read(), run_id: "remote" }].map(record => JSON.stringify(record)).join("\n"));
		const options = { inputDirectory: temp.path, outputDirectory: path.join(temp.path, "report") };
		expect((await generateTelemetryReport({ ...options, query: { git_dirty: [false] } })).report.inventory).toMatchObject({ runs: 1, calls: 2 });
		const { report } = await generateTelemetryReport({ ...options, query: { git_commits: [git.commit], tools: ["read"] } });
		expect(report.tools).toMatchObject([{ tool: "read", calls: 1 }]);
	});

	it("首次使用生成空报告，显式指定不存在的输入目录则报错", async () => {
		setTestHome(temp.path);
		const outputDirectory = path.join(temp.path, "report");
		expect((await generateTelemetryReport({ outputDirectory })).report.inventory.calls).toBe(0);
		await expect(generateTelemetryReport({ outputDirectory, inputDirectory: path.join(temp.path, "missing") })).rejects.toMatchObject({ code: "ENOENT" });
	});
});

describe("搜索、读取与编辑的归因", () => {
	it("范围读取定位到相交区域，后续编辑只在文件级算作有效采用", () => {
		const search = grep(0, [region(1, 9), region(10, 20)]);
		const { candidate_ranking: ranking } = live([search, read(1, region(12, 13)), call(2, "edit", { targets: [file()] })]).report;
		expect(ranking.file_level).toMatchObject({ exposures: 1, actions: { inspection: 1, mutation: 1, productive: 1 } });
		expect(ranking.region_level).toMatchObject({ exposures: 2, immediate: { mrr: { value: 0.5 } }, actions: { inspection: 1, productive: 0 } });
		expect(ranking.by_source["text-literal"]).toMatchObject({ participation_exposures: 1, exclusive_productive: 1 });
		expect(live([search, read()]).report.candidate_ranking.region_level.immediate).toMatchObject({ adopted_lists: 0, unknown_lists: 1 });
	});

	it("只把采用归给最近一次搜索，不把脚本子调用或同批读取当作模型决策", () => {
		const batch = { id: "parallel", size: 2 };
		const { candidate_ranking, inventory } = live([
			call(0, "codemode"), { ...find(1), parent_call_id: "call-0" },
			{ ...find(2), batch: { ...batch, index: 0 } }, { ...read(3), batch: { ...batch, index: 1 } },
			find(4), read(5), call(6, "edit", { targets: [file()] }),
		]).report;
		expect(inventory.calls).toBe(7);
		expect(candidate_ranking.file_level).toMatchObject({ producer_calls: 2, search_abandonment: 1,
			broad: { adopted_lists: 1 }, actions: { inspection: 1, mutation: 1, productive: 1 } });
	});

	it.each([[10, 300, 1], [11, 300, 0], [10, 301, 0]])("后续第 %i 次调用、间隔 %i 秒的采用窗口", (index, seconds, expected) => {
		const time = at(1 + seconds);
		const calls = [find(), ...Array.from({ length: index - 1 }, (_, i) => call(i + 1, "bash")),
			{ ...read(index), at: time, started_at: at(seconds), ended_at: time }];
		expect(live(calls).report.candidate_ranking.file_level.broad.adopted_lists).toBe(expected);
	});

	it("按展示顺序统计排名，同一文件读两次不算两个候选", () => {
		const paths = Array.from({ length: 6 }, (_, i) => `src/${i + 1}.ts`);
		const selected = file("src/4.ts");
		const ranking = live([find(0, paths), read(1, selected), read(2, file("src/2.ts")), read(3, selected),
			call(4, "edit", { targets: [selected] })]).report.candidate_ranking.file_level;
		expect(ranking.immediate.mrr.value).toBe(0.25);
		expect(ranking.immediate.hit_at_k.map(item => item.converted_lists)).toEqual([0, 0, 1, 1]);
		expect(ranking.pre_refinement.retention_at_k[1]).toMatchObject({ adopted_events: 4, retained_events: 1 });
		expect(ranking.actions).toMatchObject({ inspection: 2, productive: 1 });
	});

	it("grep 区分直接命中、关联找回和空搜索，只按已展示的列表计算采用率", () => {
		const { grep: stats, search_effectiveness } = live([grep(0, [region(1, 3)]), read(),
			grep(2, [region(5, 7)], "related"), call(3, "edit", { targets: [file()] }), grep(4, []), find(5)]).report;
		expect(stats).toMatchObject({ direct_match: { numerator: 1 }, related_recovery: { value: 0.5 }, empty_result: { numerator: 1 } });
		expect(stats.ranking.by_algorithm[GREP_RANKING_ALGORITHM]).toMatchObject({ calls: 3, immediate: { lists: 2, adopted_lists: 2 }, productive: { adopted_lists: 1 } });
		expect(search_effectiveness).toMatchObject({ calls: 4, scanned_files: 3, calls_with_scanned_file_count: 3, downstream_inspections: 1, downstream_mutations: 1 });
	});

	it("多目录搜索记录范围修复，同批编辑分别保留成功与失败", () => {
		const { tools, edit } = live([call(0, "find", { fields: { input_path_count: 2, scope_count: 2, scope_error_count: 1 },
			repair: { status: "repaired", operations: ["split_path_list"], fanout: { field: "path", count: 2, separator: "whitespace" } } }),
			read(1, file("a.ts")),
			...["a.ts", "b.ts"].map((path, index) => call(index + 2, "edit", { batch: { id: "edit", size: 2, index }, targets: [file(path)],
				...(index === 0 ? { fields: { changed: true } } : { status: "error", error: { code: "FILE_NOT_FOUND" } }) })),
		]).report;
		expect(edit).toMatchObject({ successful_calls: 1, failed_calls: 1, batches: { multi_file_batches: 1, partial_failure_batches: 1 } });
		expect(tools.find(tool => tool.tool === "find")).toMatchObject({ multi_scope_calls: 1, scope_errors: 1, repair: { fanout_calls: 1 } });
	});
});

describe("当前会话报告展示", () => {
	it("grep 第十名被读取时展示对应的 MRR 和 nDCG@10", async () => {
		const regions = Array.from({ length: 10 }, (_, i) => region(1, 3, `src/${i + 1}.ts`));
		const data = live([grep(0, regions), read(1, file("src/10.ts"))]);
		const lines = await renderReport(160, ui => show({ ui }, data));
		expect(lines.join("\n")).toContain(`immediate MRR/nDCG10 0.100/${(1 / Math.log2(11)).toFixed(3)}`);
	});

	it.each([48, 100])("在 %i 列终端内显示工具统计", async width => {
		const lines = await renderReport(width, ui => show({ ui }, live([find(), read()])));
		expect(lines.join("\n")).toContain(width >= 80 ? "Success Errors" : "1 calls");
		expect(lines.every(line => visibleWidth(line) <= width)).toBe(true);
	});
});
