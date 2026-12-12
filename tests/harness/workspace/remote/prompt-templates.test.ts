import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { expandPromptTemplate } from "../../../../src/harness/context/templates/template.ts";
import { WorkspaceResources } from "../../../../src/harness/context/resources/catalog.ts";
import { createRemoteSession } from "../../../../src/harness/runtime/workspace-bindings/remote/session.ts";
import { openRemoteWorkspace } from "../../../../src/harness/workspace/remote/workspace.ts";
import { userPromptPaths } from "../../../../src/harness/context/templates/discovery.ts";
import { preserveEnv, setTestHome } from "../../../helpers/lifecycle.ts";
import { startTestSshd } from "../../../helpers/sshd.ts";

preserveEnv("HOME", "USERPROFILE");

it.runIf(process.env.OPI_TEST_SSHD === "1")("受信任的 SSH 会话发现项目模板并展开参数", async () => {
	const server = await startTestSshd();
	try {
		const { dir, root } = server;
		const cwd = path.join(root, "src"), pi = path.join(cwd, ".pi/prompts"), agents = path.join(root, ".agents/prompts");
		const personal = path.join(dir, ".agents/prompts/personal.md");
		for (const folder of [pi, agents, path.join(root, ".git"), path.dirname(personal)]) await mkdir(folder, { recursive: true });
		setTestHome(dir);
		await writeFile(personal, "Personal template");
		await writeFile(path.join(pi, "body"), "---\ndescription: Inspect changes\nargument-hint: target\n---\nInspect $1 with ${2:-tests}");
		await symlink("body", path.join(pi, "inspect.md"));
		await symlink(path.join(pi, "body"), path.join(agents, "escape.md"));
		await writeFile(path.join(agents, "inspect.md"), "shadowed");

		const workspace = await openRemoteWorkspace({ protocol: "ssh", authority: "fixture", path: cwd });
		const session = createRemoteSession(workspace, dir);
		const resources = new WorkspaceResources();
		try {
			for (const file of userPromptPaths()) resources.extend("prompts", file, "user");
			await session.discoverProjectResources(root, resources);
			expect([...resources.prompts.keys()]).toEqual(["personal"]);
			await session.discoverProjectResources(dir, resources);
			expect([...resources.prompts.keys()]).toEqual(["personal", "inspect"]);
			expect(resources.prompts.get("inspect")?.filePath).toBe(path.join(pi, "inspect.md"));
			expect(resources.diagnostics).toEqual([]);
			expect([...resources.conflictWarnings()]).toEqual([
				`模板 /inspect 同名冲突\n生效　远端项目 · ${path.join(pi, "inspect.md")}\n忽略　远端项目 · ${path.join(agents, "inspect.md")}`,
			]);
			expect(expandPromptTemplate('/inspect "two words"', [...resources.prompts.values()]).trim()).toBe("Inspect two words with tests");
		} finally { await workspace.dispose(); }
	} finally { await server.dispose(); }
});
