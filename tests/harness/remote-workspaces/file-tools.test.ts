import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, onTestFinished } from "vitest";
import { openRemoteWorkspace } from "../../../src/harness/remote-workspaces/workspace.ts";
import { fileResult } from "../../../src/harness/remote-workspaces/client/file-results.ts";
import { createRemoteSession } from "../../../src/harness/remote-workspaces/extensions/session.ts";
import { localSession } from "../../../src/harness/extensions/session.ts";
import { registerWorkspaceTools } from "../../../src/harness/extensions/workspace-tools.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { startTestSshd } from "../../helpers/sshd.ts";
import { executeTool, textResult } from "../file-tools/extension-fixture.ts";

import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";

preserveEnv("PI_FILE_TOOLS_CONFIG", "PI_APPROVAL_GATE_CONFIG");
const temp = useTempDir("opi-file-contract-");

it("SSH 拒绝只有展示字段的成功结果和损坏的编辑提示", () => {
	for (const [tool, payload] of [
		["edit", { status: "applied", path: "a.ts", diff: "", replacements: 1 }],
		["ls", { path: ".", truncated: false, entries: [null] }],
		["ls", { status: "failed", path: ".", truncated: false, entries: [] }],
		["edit", { status: "failed", error: { code: "EDIT_VALIDATION_FAILED", message: "invalid edits",
			details: { total_errors: 2, shown_errors: 2 }, errors: [{ code: "OLD_TEXT_NOT_UNIQUE", message: "ambiguous",
				details: { matches: 2, shown: 1, hints: [{ line: 1, old: "x" }] } }] } }],
	] as const) expect(() => fileResult(tool, payload)).toThrow(`Invalid remote ${tool} result`);
});

for (const site of ["local", "ssh"]) {
	const test = it.runIf(site === "local" || process.env.OPI_TEST_SSHD === "1");
	async function openTools() {
		const server = site === "ssh" ? await startTestSshd() : undefined;
		if (server) onTestFinished(() => server.dispose());
		const ws = server && await openRemoteWorkspace({ protocol: "ssh", authority: "fixture", path: server.root });
		if (ws) onTestFinished(() => ws.dispose());
		const workspace = ws ? createRemoteSession(ws, temp.path, { contextFiles: false, skills: "off" }) : localSession({ enableSkills: false });
		const ctx = { cwd: temp.path, sessionManager: SessionManager.inMemory(temp.path), isProjectTrusted: () => false, hasUI: false };
		const { registered, handlers } = registerExtension(pi => registerWorkspaceTools(pi, workspace.bind(pi)), {
			registerFlag() {}, getAllTools: () => registered.map(({ name }) => ({ name, sourceInfo: { path: "<inline:tools-runtime>" } })),
		});
		return {
			root: workspace.site.cwd(ctx), platform: workspace.site.platform, ctx, handlers,
			run: (name: string, input: unknown) => executeTool(registered, name, input, ctx),
			async shutdown() { await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); },
		};
	}

	test(`${site}: 修复用户配置后可以写入并读取文件`, async () => {
		const { run, shutdown } = await openTools();
		onTestFinished(shutdown);
		const config = path.join(temp.path, "user.jsonc");
		process.env.PI_FILE_TOOLS_CONFIG = config;
		await writeFile(config, "invalid");
		const write = () => run("write", { path: "note.txt", content: "saved" });
		await expect(write()).resolves.toMatchObject({ details: { error: { code: "CONFIG_ERROR" } } });
		await writeFile(config, "{}");
		await expect(write()).resolves.toMatchObject({ details: { status: "written" } });
		expect(textResult(await run("read", { path: "note.txt" }))).toContain("saved");
	});

	test(`${site}: 审批拒绝受保护的相对路径，允许的文件写入工作区`, async () => {
		const { root, ctx, handlers, run, shutdown } = await openTools();
		onTestFinished(shutdown);
		const config = path.join(temp.path, "gate.jsonc");
		process.env.PI_APPROVAL_GATE_CONFIG = config;
		await writeFile(config, JSON.stringify({ tools: { write: { facts: {
			locked: { path_globs: [path.join(root, "locked.txt")], action: "deny", reason: "locked file" },
		} } } }));
		const approve = (input: { path: string; content: string }) => handlers.get("tool_call")?.({ type: "tool_call", toolName: "write", toolCallId: "w", input }, ctx);
		expect(await approve({ path: "locked.txt", content: "blocked" })).toMatchObject({ block: true, reason: expect.stringContaining("locked file") });
		const ordinary = { path: "approved.txt", content: "saved" };
		expect(await approve(ordinary)).toBeUndefined();
		expect((await run("write", ordinary)).details).toMatchObject({ status: "written" });
		expect(await readFile(path.join(root, ordinary.path), "utf8")).toBe("saved");
	});

	test(`${site}: 文件搜索和 Shell 使用工作区子目录，搜索保留有效范围`, async () => {
		const { root, platform, run, shutdown } = await openTools();
		onTestFinished(shutdown);
		await mkdir(path.join(root, "sub"));
		await writeFile(path.join(root, "sub", "note.txt"), "workspace-note");
		const config = path.join(root, ".pi", "configs");
		await mkdir(config, { recursive: true });
		await writeFile(path.join(config, "file-tools.jsonc"), JSON.stringify({ blocked_path: ["private.txt"] }));
		expect((await run("write", { path: "private.txt", content: "blocked" })).details).toMatchObject({ error: { code: "PROTECTED_PATH" } });
		expect((await run("find", { query: "note", path: ["sub", "skill://unloaded"] })).details).toMatchObject({
			matches: [{ path: "sub/note.txt" }], scope_errors: [{ path: "skill://unloaded", error: { code: "ACCESS_DENIED" } }],
		});
		const shell = platform === "win32" ? "powershell" : "bash";
		expect(textResult(await run(shell, { workdir: "sub", command: shell === "bash" ? "cat note.txt" : "Get-Content note.txt" }))).toContain("workspace-note");
	});

	test(`${site}: 编辑失败保留可重试的唯一上下文`, async () => {
		const { root, run, shutdown } = await openTools();
		onTestFinished(shutdown);
		await writeFile(path.join(root, "items.txt"), "a=x\nb=x\n");
		await run("read", { path: "items.txt" });
		const result = await run("edit", { path: "items.txt", edits: [{ old: "=x", new: "=y" }] });
		expect(result.details).toMatchObject({ error: { code: "OLD_TEXT_NOT_UNIQUE", details: { matches: 2, shown: 2 } } });
		expect(textResult(result)).toContain('line 2 old="b=x" new="b=y"');
		expect(await readFile(path.join(root, "items.txt"), "utf8")).toBe("a=x\nb=x\n");
	});

	test(`${site}: 配置读取期间关闭工具集不会开始写入`, async () => {
		const { root, run, shutdown } = await openTools();
		const pending = run("write", { path: "pending.txt", content: "late" });
		await shutdown();
		await expect(pending).resolves.toMatchObject({ details: { error: { code: "OPERATION_ABORTED" } } });
		await expect(stat(path.join(root, "pending.txt"))).rejects.toMatchObject({ code: "ENOENT" });
	});
}

it.runIf(process.env.OPI_TEST_SSHD === "1")("预装 worker 在远端扫描和改写文件，只传所选结果", async () => {
	const server = await startTestSshd();
	try {
		const { dir, root } = server;
		// 记录实际送入 OpenSSH 和从中读出的帧，而不是从模型结果大小推断传输量。
		const client = path.dirname(server.clientConfig);
		await writeFile(path.join(client, "ssh"), '#!/bin/bash\nset -o pipefail\nd=${0%/*}\ntee "$d/requests" | "$(command -p -v ssh)" -F "$d/config" "$@" | tee "$d/responses"\n');
		const large = "// generated source\n".repeat(40_000);
		const file = "generated.ts";
		await writeFile(path.join(root, file), large + "export function needle() { return 1; }\n");
		await writeFile(path.join(root, "other.ts"), "export {};\n");
		const ws = await openRemoteWorkspace({ protocol: "ssh", authority: "fixture", path: root });
		const ctx = { cwd: dir, sessionManager: SessionManager.inMemory(dir), isProjectTrusted: () => false };
		const { registered, handlers } = registerExtension(pi => registerWorkspaceTools(pi, createRemoteSession(ws, dir, { contextFiles: false, skills: "off" }).bind(pi)), { registerFlag() {} });
		const tool = (name: string, args: unknown) => executeTool(registered, name, args, ctx);
		try {
			const grep = await tool("grep", { query: "needl[e]", mode: "regex" });
			expect(textResult(grep)).toContain(`${file}:40001`);
			expect(textResult(await tool("read", { path: file, lines: "40001" }))).toContain("return 1");
			expect((await tool("edit", { path: "missing.ts", edits: [{ old: "", new: "x" }] })).details)
				.toMatchObject({ status: "failed", error: { code: "INVALID_OPERATION" } });
			const edit = await tool("edit", { path: file, edits: [{ old: "return 1", new: "return 2" }] });
			expect(edit.details).toMatchObject({ status: "applied" });
			expect(await readFile(path.join(root, file), "utf8")).toBe(large + "export function needle() { return 2; }\n");
			for (const [name, limit] of [["requests", 64 * 1024], ["responses", 32 * 1024]] as const) {
				expect((await stat(path.join(client, name))).size).toBeLessThan(limit);
			}
		} finally { await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); await ws.dispose(); }
	} finally { await server.dispose(); }
}, 15000);
