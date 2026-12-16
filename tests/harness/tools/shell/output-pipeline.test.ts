import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ShellLimits } from "../../../../src/harness/tools/shell/runtime/config.ts";
import { runBash, useShellWorkspace } from "./fixture.ts";

const temp = useShellWorkspace("o-pi-bash-output-");

async function readOutput(output: string | Buffer, limits: Partial<ShellLimits> = {}) {
	await writeFile(path.join(temp.path, "output.log"), output);
	return runBash(temp.path, "cat output.log", { limits });
}

describe("Bash 输出链路", () => {
	it("下载进度、重复行和空行只在模型正文中折叠，脚本和日志保留原文", async () => {
		const text = "下载 10%\r下载 100%\n重试\n重试\n重试\n\n\n\n完成\n";
		const result = await readOutput(text);
		expect(result.content).toMatch(/output=compacted\]\n下载 100% \[1 progress updates omitted\]\n重试\n\[same line repeated 2 more times\]\n\n\n完成\n$/);
		expect(result.structuredContent).toMatchObject({ output: text, truncated: false });
		if (!result.details.full_output_path) throw new Error("缺少日志");
		expect(await readFile(result.details.full_output_path, "utf8")).toBe(text);
	});

	it.each([
		["json", '{"status":"ok"}\n'.repeat(3)],
		["xml", `<results>\n${"<pass/>\n".repeat(3)}</results>\n`],
		["diff", `--- a/log\n+++ b/log\n@@ -0,0 +1,3 @@\n${"+ok\n".repeat(3)}`],
	])("%s 中的重复行不折叠", async (format, text) => {
		const result = await readOutput(text);
		expect(result.details).toMatchObject({ output_format: format, output_state: "complete" });
		expect(result.content.endsWith(`\n${text}`)).toBe(true);
	});

	it("日志写满后模型仍说明中间有缺口并返回最后一行，脚本仍拿到原文", async () => {
		const text = `开始\n${"正在等待\n".repeat(4_000)}已完成\n`;
		const result = await readOutput(text, { success_output_bytes: 1024, failure_output_bytes: 1024, live_output_bytes: 1024, max_capture_bytes: 1024 });
		expect(result.details).toMatchObject({ output_state: "capture_truncated", capture_complete: false, total_lines: 4_002 });
		expect(result.content).toMatch(/开始\n[\s\S]*raw bytes outside preview[\s\S]*已完成\n$/);
		expect(result.structuredContent).toMatchObject({ output: text, truncated: false });
		if (!result.details.full_output_path) throw new Error("缺少日志");
		expect(await readFile(result.details.full_output_path)).toEqual(Buffer.from(text).subarray(0, 1024));
	});

	it("日志恰好写满时仍完整，超过一个字节就保留受限日志", async () => {
		const prefix = "x".repeat(1024);
		const limits = { max_capture_bytes: 1024 };
		const exact = await readOutput(prefix, limits);
		expect(exact.details).toMatchObject({ output_state: "complete", capture_complete: true });
		expect(exact.details.full_output_path).toBeUndefined();

		const over = await readOutput(prefix + "!", limits);
		expect(over.details).toMatchObject({ output_state: "capture_truncated", capture_complete: false });
		expect(over.structuredContent).toMatchObject({ output: prefix + "!", truncated: false });
		if (!over.details.full_output_path) throw new Error("缺少日志");
		expect(await readFile(over.details.full_output_path, "utf8")).toBe(prefix);
	});

	it("大 JSON 的模型摘要标明不完整，脚本单独保留 1 MiB 内的首尾", async () => {
		const text = JSON.stringify({ start: true, entries: Array.from({ length: 100_000 }, (_, i) => `检查 ${i} 通过😀`), end: true });
		const result = await readOutput(text, { success_output_bytes: 1024 });
		expect(result.details).toMatchObject({ output_format: "json", output_state: "truncated", total_bytes: Buffer.byteLength(text) });
		expect(result.content).toContain("not a complete JSON document");
		expect(result.content).not.toContain("�");
		expect(result.details.returned_bytes).toBeLessThanOrEqual(1024);
		const script = result.structuredContent;
		expect(script.truncated).toBe(true);
		const [head, tail] = script.output.split("\n[output omitted]\n");
		expect(head && text.startsWith(head)).toBe(true);
		expect(tail && text.endsWith(tail)).toBe(true);
		expect(Buffer.byteLength(script.output)).toBeLessThanOrEqual(1024 * 1024);
		if (!script.full_output_path) throw new Error("缺少日志");
		expect(await readFile(script.full_output_path, "utf8")).toBe(text);
	});

	it("彩色测试报告去色后能完整展示，只有脚本截断时也保留日志", async () => {
		const text = Array.from({ length: 50_000 }, (_, i) => `\x1b[32mPASS\x1b[0m test ${i}\n`).join("");
		const result = await readOutput(text, { success_output_bytes: 1024 * 1024 });
		expect(result.content).toContain("output=complete]\nPASS test 0\n");
		expect(result.content.endsWith("PASS test 49999\n")).toBe(true);
		const log = result.structuredContent.full_output_path;
		if (!log) throw new Error("缺少脚本日志");
		expect(result.structuredContent.truncated).toBe(true);
		expect(result.details.full_output_path).toBe(log);
		expect(await readFile(log, "utf8")).toBe(text);
	});

	it("非 UTF-8 日志以解码后的大小限制脚本输出，磁盘保留原始编码", async () => {
		const bytes = Buffer.from("résumé: pièce enregistrée\n".repeat(35_000), "latin1");
		const result = await readOutput(bytes);
		expect(result.structuredContent.truncated).toBe(true);
		expect(Buffer.byteLength(result.structuredContent.output)).toBeLessThanOrEqual(1024 * 1024);
		const log = result.details.full_output_path;
		if (!log) throw new Error("缺少日志");
		expect(result.content).toContain(` full=${log}]`);
		expect(await readFile(log)).toEqual(bytes);
	});

	it("构建失败的长日志保留首尾及中间诊断，不重复重叠的错误上下文", async () => {
		const text = Array.from({ length: 100 }, (_, i) => i === 1 || i === 50 ? `error: target ${i} failed` : `compiling package ${i}`).join("\n");
		await writeFile(path.join(temp.path, "build.log"), text);
		const result = await runBash(temp.path, "cat build.log >&2; exit 1", { limits: { failure_output_bytes: 1024 } });
		expect(result.details).toMatchObject({ exit_code: 1, output_state: "truncated" });
		expect(result.details.returned_bytes).toBeLessThanOrEqual(1024);
		for (const line of ["compiling package 0", "error: target 1 failed", "error: target 50 failed", "compiling package 99"]) {
			expect(result.content.split("\n").filter(value => value === line)).toHaveLength(1);
		}
	});
});
