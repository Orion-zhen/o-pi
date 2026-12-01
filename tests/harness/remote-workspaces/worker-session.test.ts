import { spawn } from "node:child_process";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { openWorkerSession, type WorkerProcess } from "../../../src/harness/remote-workspaces/client/session.ts";
import { RemoteFileSystem } from "../../../src/harness/remote-workspaces/client/filesystem.ts";
import { remoteProjectResources } from "../../../src/harness/remote-workspaces/client/project-resources.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const project = useTempDir("opi-worker-session-");
const worker = fileURLToPath(new URL("../../../src/remote-worker/main.ts", import.meta.url));
function launch(): WorkerProcess {
	return { child: spawn("bun", [worker], { stdio: "pipe" }), label: "Worker",
		spawnError: error => error.message, exitMessage: (_code, stderr) => stderr };
}

it("握手后取消启动信号不影响读取附件", async () => {
	const root = await realpath(project.path);
	const content = Buffer.from([0, 10, 13, 255]);
	await writeFile(path.join(root, "attachment.bin"), content);
	const controller = new AbortController();
	const { info, session } = await openWorkerSession(launch(), root, controller.signal);
	try {
		controller.abort();
		expect(info).toMatchObject({ root, platform: process.platform });
		expect(await session.collect(["read-attachment", "attachment.bin"], content.length)).toEqual({ value: path.join(root, "attachment.bin"), bytes: content });
	} finally { await session.dispose(); }
});

it("取消尚未完成的握手时回收 worker", async () => {
	const process = launch();
	const controller = new AbortController();
	const opening = openWorkerSession(process, project.path, controller.signal);
	controller.abort(new Error("cancelled startup"));
	await expect(opening).rejects.toBe(controller.signal.reason);
	expect(process.child.exitCode !== null || process.child.signalCode !== null).toBe(true);
});

it("同一连接按完整记录读取跨帧模板和目录项", async () => {
	const dir = path.join(project.path, ".pi", "prompts");
	await mkdir(dir, { recursive: true });
	const content = "跨帧模板".repeat(12000);
	await writeFile(path.join(dir, "large.md"), content);
	await writeFile(path.join(dir, "small.md"), "small");
	const { info, session } = await openWorkerSession(launch(), project.path);
	try {
		const files = new RemoteFileSystem(session, info.paths);
		const resources = remoteProjectResources(session, info.paths);
		const templates = new Map<string, string>();
		const [entries] = await Promise.all([
			files.readdir(dir),
			resources.promptTemplates(file => templates.set(info.paths.basename(file.path), file.content)),
		]);
		expect(entries.map(entry => entry.name).sort()).toEqual(["large.md", "small.md"]);
		expect(templates).toEqual(new Map([["large.md", content], ["small.md", "small"]]));
	} finally { await session.dispose(); }
});
