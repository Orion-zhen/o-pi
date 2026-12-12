import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { fsValue } from "../../../../src/harness/workspace/filesystem/contracts/result.ts";
import { NodeNativeFileSystem } from "../../../../src/harness/workspace/filesystem/platform/node/native-filesystem.ts";
import { FileToolsHost } from "../../../../src/harness/tools/files/runtime/host.ts";
import { isFailed } from "../../../../src/harness/tools/files/shared/result.ts";
import { fileConfig } from "../../../helpers/file-config.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";

const workspace = useTempDir("o-pi-content-");

async function openScan(input: string) {
	const host = new FileToolsHost();
	onTestFinished(() => host.dispose());
	const cwd = workspace.path;
	const opened = await host.open({ cwd, sessionId: "scan", config: await fileConfig(cwd) });
	if (isFailed(opened)) throw new Error(opened.error.message);
	const { filesystem, dispose } = opened;
	const file = fsValue(await filesystem.paths.resolveExisting(input, { expected: "file", followFinalSymlink: false }));
	const scan = filesystem.content.scanLines(file, fsValue(await filesystem.metadata.stat(file)));
	return { scan, dispose };
}

describe("流式搜索文件内容", () => {
	it("长行中的多字节字符和换行跨越读取边界时，保留行内容和字节位置", async () => {
		const first = "x".repeat(65_535) + "β";
		const second = "y".repeat(65_533);
		await writeFile(path.join(workspace.path, "long.txt"), `${first}\n${second}\r\nend`);
		const { scan } = await openScan("long.txt");
		const lines = (await Array.fromAsync(scan)).map(fsValue);
		expect(lines).toEqual([
			{ line: 1, text: first, byteStart: 0, byteEnd: 65_537 },
			{ line: 2, text: second, byteStart: 65_538, byteEnd: 131_071 },
			{ line: 3, text: "end", byteStart: 131_073, byteEnd: 131_076 },
		]);
	});

	it("取快照后、扫描前文件被改写时报告快照失效", async () => {
		const file = path.join(workspace.path, "changing.txt");
		await writeFile(file, "line\n");
		const { scan } = await openScan("changing.txt");
		await writeFile(file, "updated line\n");
		expect((await Array.fromAsync(scan)).at(-1)).toMatchObject({ ok: false, error: { code: "changed-during-read" } });
	});

	it("扫描期间文件被改写时，读完仍报告快照失效", async () => {
		const file = path.join(workspace.path, "changing.txt");
		await writeFile(file, "first\nsecond\n");
		const { scan } = await openScan("changing.txt");
		const results = [];
		for await (const line of scan) {
			results.push(line);
			if (results.length === 1) await writeFile(file, "replaced\n");
		}
		expect(results.at(-1)).toMatchObject({ ok: false, error: { code: "changed-during-read" } });
	});

	it("提前结束扫描时关闭文件句柄", async () => {
		await writeFile(path.join(workspace.path, "early.txt"), "first\nsecond\n");
		using open = vi.spyOn(NodeNativeFileSystem.prototype, "open");
		const { scan } = await openScan("early.txt");
		const iterator = scan[Symbol.asyncIterator]();
		expect(await iterator.next()).toMatchObject({ value: { ok: true, value: { text: "first" } } });
		const handle = await open.mock.results[0]?.value;
		if (!handle) throw new Error("未打开文件");
		using close = vi.spyOn(handle, "close");
		await iterator.return?.();
		expect(close).toHaveBeenCalledOnce();
	});

	it("首行返回后关闭租约会中断后续扫描", async () => {
		await writeFile(path.join(workspace.path, "large.txt"), `first\n${"x".repeat(70_000)}\n`);
		const { scan, dispose } = await openScan("large.txt");
		const iterator = scan[Symbol.asyncIterator]();
		expect(await iterator.next()).toMatchObject({ value: { ok: true, value: { text: "first" } } });
		dispose();
		expect(await iterator.next()).toMatchObject({ value: { ok: false, error: { code: "aborted" } } });
		await iterator.return?.();
	});
});
