import { WriteStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shellOutputDirectory } from "../../../../src/harness/platform/storage/paths.ts";
import { runBash, useShellWorkspace } from "./fixture.ts";

const temp = useShellWorkspace("o-pi-bash-capture-");
const logPath = () => path.join(shellOutputDirectory(), "session", "capture.log");
afterEach(() => { vi.restoreAllMocks(); });

describe("bash 日志生命周期", () => {
	it("工作目录已不存在时报告执行错误并删除日志", async () => {
		await expect(runBash(path.join(temp.path, "missing"), "pwd")).rejects.toThrow("Working directory does not exist");
		await expect(stat(logPath())).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("日志无法创建时仍返回命令输出，只在需要保留日志时报告错误", async () => {
		await mkdir(logPath(), { recursive: true });
		const success = await runBash(temp.path, "printf ok");
		expect(success.structuredContent).toMatchObject({ output: "ok", truncated: false, capture_complete: false });
		expect(success.content).toMatch(/ output=complete\]\nok$/);
		expect(success.structuredContent).not.toHaveProperty("full_output_error");

		const failed = await runBash(temp.path, "printf failed >&2; exit 7");
		expect(failed.structuredContent).toMatchObject({ output: "failed", exit_code: 7, capture_complete: false, full_output_error: expect.any(String) });
		expect(failed.structuredContent).not.toHaveProperty("full_output_path");
		expect(failed.content).toContain("full_error=");
	});

	it("磁盘写满后仍返回输出和退出码，并清理残缺日志", async () => {
		vi.spyOn(WriteStream.prototype, "_write").mockImplementationOnce((_chunk, _encoding, callback) => {
			callback(Object.assign(new Error("disk full"), { code: "ENOSPC" }));
		});
		const result = await runBash(temp.path, "echo started; sleep 0.1; echo failed >&2; exit 7");
		expect(result.structuredContent).toMatchObject({ output: "started\nfailed\n", exit_code: 7, full_output_error: "disk full" });
		expect(result.structuredContent).not.toHaveProperty("full_output_path");
		await expect(stat(logPath())).rejects.toMatchObject({ code: "ENOENT" });
	});
});
