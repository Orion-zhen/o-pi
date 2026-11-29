import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { openSshWorkspace } from "../../../src/harness/ssh/workspace.ts";
import { createSshSession } from "../../../src/harness/extensions/ssh-workspace.ts";
import { bindLocalWorkspaceTools, registerWorkspaceTools } from "../../../src/harness/extensions/workspace-tools.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { startTestSshd } from "../../helpers/sshd.ts";
import { executeTool, textResult } from "../file-tools/extension-fixture.ts";

import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";

preserveEnv("PI_FILE_TOOLS_CONFIG");
const temp = useTempDir("opi-file-contract-");
for (const site of ["local", "ssh"]) {
	it.runIf(site === "local" || process.env.OPI_TEST_SSHD === "1")(`${site}: 修复用户配置后可以写入并读取文件`, async () => {
		const server = site === "ssh" ? await startTestSshd() : undefined;
		try {
			const ws = server && await openSshWorkspace({ host: "fixture", path: server.root });
			try {
				const ctx = { cwd: temp.path, sessionManager: SessionManager.inMemory(temp.path), isProjectTrusted: () => false };
				const { registered, handlers } = registerExtension(pi => registerWorkspaceTools(pi, ws
					? createSshSession(ws, temp.path, { contextFiles: false, skills: "off" }).bind(pi) : bindLocalWorkspaceTools(pi)), { registerFlag() {} });
				try {
					const config = path.join(temp.path, "user.jsonc");
					process.env.PI_FILE_TOOLS_CONFIG = config;
					await writeFile(config, "invalid");
					const write = () => executeTool(registered, "write", { path: "note.txt", content: "saved" }, ctx);
					await expect(write()).resolves.toMatchObject({ details: { error: { code: "CONFIG_ERROR" } } });
					await writeFile(config, "{}");
					await expect(write()).resolves.toMatchObject({ details: { status: "written" } });
					expect(textResult(await executeTool(registered, "read", { path: "note.txt" }, ctx))).toContain("saved");
				} finally { await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); }
			} finally { await ws?.dispose(); }
		} finally { await server?.dispose(); }
	});

	it.runIf(site === "local" || process.env.OPI_TEST_SSHD === "1")(`${site}: 配置读取期间关闭工具集不会开始写入`, async () => {
		const server = site === "ssh" ? await startTestSshd() : undefined;
		try {
			const ws = server && await openSshWorkspace({ host: "fixture", path: server.root });
			try {
				const ctx = { cwd: temp.path, sessionManager: SessionManager.inMemory(temp.path), isProjectTrusted: () => false };
				const { registered, handlers } = registerExtension(pi => registerWorkspaceTools(pi, ws
					? createSshSession(ws, temp.path, { contextFiles: false, skills: "off" }).bind(pi) : bindLocalWorkspaceTools(pi)), { registerFlag() {} });
				const pending = executeTool(registered, "write", { path: "pending.txt", content: "late" }, ctx);
				await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx);
				await expect(pending).resolves.toMatchObject({ details: { error: { code: "OPERATION_ABORTED" } } });
				await expect(stat(path.join(server?.root ?? temp.path, "pending.txt"))).rejects.toMatchObject({ code: "ENOENT" });
			} finally { await ws?.dispose(); }
		} finally { await server?.dispose(); }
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
		const ws = await openSshWorkspace({ host: "fixture", path: root });
		const ctx = { cwd: dir, sessionManager: SessionManager.inMemory(dir), isProjectTrusted: () => false };
		const { registered, handlers } = registerExtension(pi => registerWorkspaceTools(pi, createSshSession(ws, dir, { contextFiles: false, skills: "off" }).bind(pi)), { registerFlag() {} });
		const tool = (name: string, args: unknown) => executeTool(registered, name, args, ctx);
		try {
			const grep = await tool("grep", { query: "needl[e]", mode: "regex" });
			expect(textResult(grep)).toContain(`${file}:40001`);
			expect(textResult(await tool("read", { path: file, lines: "40001" }))).toContain("return 1");
			const edit = await tool("edit", { path: file, edits: [{ old: "return 1", new: "return 2" }] });
			expect(edit.details).toMatchObject({ status: "applied" });
			expect(await readFile(path.join(root, file), "utf8")).toBe(large + "export function needle() { return 2; }\n");
			for (const [name, limit] of [["requests", 64 * 1024], ["responses", 32 * 1024]] as const) {
				expect((await stat(path.join(client, name))).size).toBeLessThan(limit);
			}
		} finally { await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx); await ws.dispose(); }
	} finally { await server.dispose(); }
}, 15000);
