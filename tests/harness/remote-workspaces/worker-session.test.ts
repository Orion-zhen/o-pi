import { spawn } from "node:child_process";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { CONFIG_DEFINITIONS } from "../../../src/harness/config/loader.ts";
import { openWorkerSession, type WorkerProcess } from "../../../src/harness/remote-workspaces/client/session.ts";
import { RemoteFileTools } from "../../../src/harness/remote-workspaces/client/file-tools.ts";
import { fileConfig } from "../../helpers/file-config.ts";
import { RemoteFileSystem } from "../../../src/harness/remote-workspaces/client/filesystem.ts";
import { remoteProjectResources } from "../../../src/harness/remote-workspaces/client/project-resources.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const project = useTempDir("opi-worker-session-");
const worker = fileURLToPath(new URL("../../../src/remote-worker/main.ts", import.meta.url));
function launch(env = process.env): WorkerProcess {
	return { child: spawn("bun", [worker], { stdio: "pipe", env, windowsHide: true }), label: "Worker",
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

it.skipIf(process.platform === "win32")("登录 PATH 的首项目录不存在时仍可使用后续 Bash", async () => {
	const env = { ...process.env, PATH: `${path.join(project.path, "missing")}${path.delimiter}${process.env.PATH}` };
	const { session } = await openWorkerSession(launch(env), project.path);
	try { await expect(session.request(["bash", "exit 23"])).resolves.toBe(23); }
	finally { await session.dispose(); }
});

it("远端 LSP 项目配置可缺省，写入后同一会话可读取", async () => {
	const file = path.join(project.path, "lsp.jsonc");
	const { info, session } = await openWorkerSession(launch({ ...process.env, PI_LSP_PROJECT_CONFIG: file }), project.path);
	try {
		const resources = remoteProjectResources(session, info.paths);
		await expect(resources.configProject(CONFIG_DEFINITIONS.lsp)).resolves.toBeUndefined();
		await writeFile(file, "{}");
		await expect(resources.configProject(CONFIG_DEFINITIONS.lsp)).resolves.toEqual({ path: file, content: "{}" });
	} finally { await session.dispose(); }
});

it("同一连接按完整记录读取跨帧模板和目录项", async () => {
	await mkdir(path.join(project.path, ".git"));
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

it("MCP 转发跨帧消息，服务报错后仍能使用工作区", async () => {
	const root = project.path;
	await mkdir(path.join(root, ".pi"));
	await writeFile(path.join(root, ".pi/mcp.json"), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: ["server.cjs"] } } }));
	await writeFile(path.join(root, "server.cjs"), `
		process.stdin.once("data", () => {
			for (const size of [64 * 1024, 42]) {
				console.log(JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { data: "x".repeat(size) } }));
			}
			console.log("not JSON");
		});
	`);
	const { session } = await openWorkerSession(launch(), root);
	try {
		await session.request(["mcp", ["catalog"]]);
		const ready = Promise.withResolvers<void>();
		const sizes: number[] = [];
		const opening = session.collect(["mcp", ["open", "connection", "fixture"]], 128 * 1024, undefined, bytes => {
			if (bytes.length) sizes.push(JSON.parse(bytes.toString()).params.data.length);
			else ready.resolve();
		});
		await Promise.race([ready.promise, opening]);
		await session.request(["mcp", ["send", "connection", { jsonrpc: "2.0", method: "notifications/initialized" }]]);
		await expect(opening).rejects.toThrow(/JSON/iu);
		expect(sizes).toEqual([64 * 1024, 42]);
		await expect(session.request(["workspace-is-directory"])).resolves.toBe(true);
	} finally { await session.dispose(); }
});

it("同批远端写入可以分别开启和关闭进度", async () => {
	const { session } = await openWorkerSession(launch(), project.path);
	try {
		const files = new RemoteFileTools(session, async () => ({ path: "lsp.jsonc", error: "disabled" }));
		const options = { config: await fileConfig(), sessionId: "batch", pathAccess: { mounts: [], managedSchemes: [] } };
		const statuses: string[] = [];
		await files.batches.capture(["a", "b"]);
		await Promise.all([files.batches.started("a"), files.batches.started("b")]);
		const results = await Promise.all([
			files.execute(["write", { path: "a.txt", content: "first" }], options, { id: "a", onUpdate: event => statuses.push(event.status) }),
			files.execute(["write", { path: "b.txt", content: "second" }], options, { id: "b", onUpdate: undefined }),
		]);
		expect(results).toMatchObject([{ status: "written" }, { status: "written" }]);
		expect(statuses).toContain("writing");
		await files.dispose();
	} finally { await session.dispose(); }
});
