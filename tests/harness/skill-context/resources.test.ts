import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, onTestFinished, vi } from "vitest";
import { localFileRoutes } from "../../../src/harness/file-tools/pi/workspace.ts";
import { bindWorkspaceTools, registerWorkspaceTools } from "../../../src/harness/extensions/workspace-tools.ts";
import { localLspCommands } from "../../../src/harness/lsp/index.ts";
import { prepareLocalShell } from "../../../src/harness/shell-tools/local.ts";
import { executeTool } from "../file-tools/extension-fixture.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";
import { lspOperations } from "../../helpers/lsp.ts";

const temp = useTempDir("o-pi-skill-resource-");

async function start() {
	const root = path.join(temp.path, "demo"), file = path.join(root, "SKILL.md");
	await mkdir(path.join(root, "references"), { recursive: true });
	await writeFile(file, "---\nname: demo\ndescription: Demo\n---\nUse the checklist.\n");
	const ctx = { cwd: temp.path, sessionManager: SessionManager.inMemory(temp.path), isProjectTrusted: () => true };
	const documentAnalysis = vi.fn();
	const { registered, handlers } = registerExtension(pi => {
		const workspace = bindWorkspaceTools(localFileRoutes(lspOperations({ documentAnalysis })), localLspCommands, prepareLocalShell);
		registerWorkspaceTools(pi, workspace);
	}, {
		getCommands: () => [{ name: "skill:demo", source: "skill", sourceInfo: { path: file, scope: "project" } }],
		appendEntry: ctx.sessionManager.appendCustomEntry.bind(ctx.sessionManager), sendMessage() {},
	});
	onTestFinished(async () => { await handlers.get("session_shutdown")?.({}, ctx); });
	return { root, documentAnalysis, session: ctx.sessionManager,
		load: () => handlers.get("input")?.({ text: "/skill:demo" }, ctx),
		run: (name: string, params: unknown) => executeTool(registered, name, params, ctx),
	};
}

it("加载后可列出、搜索和读写资源；路径用规范的技能地址显示", async () => {
	const { root, load, run, documentAnalysis, session } = await start();
	const resource = "skill://demo/references/checklist.md";
	const beforeLoad = session.appendMessage({ role: "user", content: "检查清单", timestamp: Date.now() });
	await writeFile(path.join(root, "references/checklist.md"), "before");
	expect((await run("ls", { path: "skill://demo/" })).details).toMatchObject({ error: { code: "ACCESS_DENIED" } });
	await load();
	const listed = await run("ls", { path: "skill://demo/" });
	expect(listed.details).toMatchObject({ path: "skill://demo", entries: expect.arrayContaining([expect.objectContaining({ path: "skill://demo/references" })]) });
	const found = await run("find", { query: "checklist", path: ["skill://demo"] });
	expect(found.details).toMatchObject({ matches: [{ path: resource, kind: "file" }] });
	const grepped = await run("grep", { query: "before", path: ["skill://demo/references", "skill://not-loaded"] });
	expect(grepped.details).toMatchObject({
		regions: expect.arrayContaining([expect.objectContaining({ path: resource })]),
		scope_errors: [{ path: "skill://not-loaded", error: { code: "ACCESS_DENIED" } }],
	});
	const read = await run("read", { path: resource });
	expect(read.details).toMatchObject({ path: resource, skill_resource: { skill: "demo", path: "references/checklist.md" } });
	for (const result of [listed, found, grepped, read]) expect(JSON.stringify(result)).not.toContain(root);
	expect(documentAnalysis).not.toHaveBeenCalled();
	expect((await run("edit", { path: resource, edits: [{ old: "before", new: "after" }] })).details).toMatchObject({ status: "applied", path: resource });
	expect(await readFile(path.join(root, "references/checklist.md"), "utf8")).toBe("after");
	const notes = "skill://demo/references/notes.md";
	expect((await run("write", { path: notes, content: "notes" })).details).toMatchObject({ status: "written", path: notes });
	expect(await readFile(path.join(root, "references/notes.md"), "utf8")).toBe("notes");
	for (const path of ["skill://demo//", "skill://demo/references/", "skill://demo/../other", "skill://demo/%2e%2e/other"]) {
		expect((await run("ls", { path })).details).toMatchObject({ error: { code: "INVALID_PATH" } });
	}
	session.branch(beforeLoad);
	expect((await run("read", { path: notes })).details).toMatchObject({ error: { code: "ACCESS_DENIED" } });
});

it("按页读取技能附带的 PDF，保留逻辑地址与图片", async () => {
	const { root, load, run } = await start();
	await writeFile(path.join(root, "document.pdf"), await readFile(new URL("../file-tools/fixtures/read/two-page.pdf", import.meta.url)));
	await load();
	const result = await run("read", { path: "skill://demo/document.pdf", pages: "2" });
	expect(result.details).toMatchObject({ path: "skill://demo/document.pdf", pages: [{ number: 2, label: "A-1" }] });
	expect(result.content[0]?.text).toContain('path="skill://demo/document.pdf"');
	expect(result.content.some(item => item.type === "image")).toBe(true);
});

it.skipIf(process.platform === "win32")("Shell 可以在技能根运行，但不能跟随链接进入根外", async () => {
	const { run, root, load } = await start();
	await symlink(temp.path, path.join(root, "outside"));
	await load();
	const pwd = (workdir: string) => run("bash", { command: "pwd", workdir });
	expect((await pwd("skill://demo/")).content[0]?.text).toContain(root);
	expect((await pwd("skill://demo/outside")).content[0]?.text).toContain("SKILL_RESOURCE_ACCESS_DENIED");
});
