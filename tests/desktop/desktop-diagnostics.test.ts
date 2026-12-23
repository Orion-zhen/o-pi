import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { DesktopDiagnostics } from "../../src/desktop/diagnostics/recorder.ts";
import { useTempDir } from "../helpers/lifecycle.ts";

const temp = useTempDir("opi-desktop-diagnostics-");

it("重连后的帧确认不会误记上个连接尚未确认的会话选择", async () => {
	const log = new DesktopDiagnostics(path.join(temp.path, "gui-timing.jsonl"), true);
	const selected = { type: "selected", session: { id: "current", cwd: temp.path, path: path.join(temp.path, "current.jsonl") } } as const;
	log.delivery({ kind: "frame", id: 1, events: [{ type: "selected", session: null }] }, 100);
	log.delivery({ kind: "frame", id: 2, events: [selected] }, 110);
	log.reset();
	log.delivery({ kind: "frame", id: 1, events: [selected] }, 120);
	log.delivery({ kind: "frame", id: 2, events: [{ type: "activity", value: [] }] }, 130);
	log.acknowledge(2, 140);
	await log.close();
	const records: { phase: string; deliveryId?: number }[] = (await readFile(log.file, "utf8")).trim().split("\n").map(line => JSON.parse(line));
	expect(records.filter(item => item.phase === "renderer_applied")).toMatchObject([{ deliveryId: 1 }]);
});

it("启动时轮转已满的日志，退出前写完工作区请求且不记录路径", async () => {
	const file = path.join(temp.path, "gui-timing.jsonl");
	const previous = '{"phase":"start"}\n'.repeat(Math.floor(2 * 1024 * 1024 / 18));
	await writeFile(file, previous);
	const log = new DesktopDiagnostics(file, true);
	log.request("0", { value: { action: "workspace", path: temp.path }, sessionId: null });
	log.result("0", false);
	await log.close();
	expect(await readFile(`${file}.1`, "utf8")).toBe(previous);
	const text = await readFile(file, "utf8");
	expect(text).not.toContain(temp.path);
	expect(text.trim().split("\n").map(line => JSON.parse(line))).toMatchObject([
		{ phase: "start" }, { phase: "main_received", action: "workspace", requestId: "0" },
		{ phase: "request_settled", requestId: "0", failed: false },
	]);
});
