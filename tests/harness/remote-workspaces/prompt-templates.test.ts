import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { expandPromptTemplate } from "../../../src/harness/prompt-resources/template.ts";
import { WorkspaceResources } from "../../../src/harness/project-resources/catalog.ts";
import { createRemoteSession } from "../../../src/harness/remote-workspaces/extensions/session.ts";
import agentsPrompts from "../../../src/harness/extensions/agents-prompts.ts";
import { openRemoteWorkspace } from "../../../src/harness/remote-workspaces/workspace.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { preserveEnv, setTestHome } from "../../helpers/lifecycle.ts";
import { startTestSshd } from "../../helpers/sshd.ts";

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
		const { handlers } = registerExtension(api => agentsPrompts(api, createRemoteSession(workspace, dir, { contextFiles: false, skills: "off" }).templates()));
		const discover = (trusted: boolean, state = dir) => handlers.get("resources_discover")?.({ cwd: state }, { cwd: state, isProjectTrusted: () => trusted });
		let staged: string[];
		try {
			expect(await discover(false)).toEqual({ promptPaths: [personal] });
			expect(await discover(true, root)).toEqual({ promptPaths: [personal] });
			const result = await discover(true);
			if (!result || typeof result !== "object" || !("promptPaths" in result) || !Array.isArray(result.promptPaths)) throw new Error("未发现模板");
			staged = result.promptPaths.filter(file => typeof file === "string" && file !== personal);
			expect(staged.map(file => path.basename(file))).toEqual(["inspect.md"]);
			const resources = new WorkspaceResources();
			for (const file of staged) resources.extend("prompts", file, "project");
			expect(resources.diagnostics).toEqual([]);
			expect(expandPromptTemplate('/inspect "two words"', [...resources.prompts.values()]).trim()).toBe("Inspect two words with tests");
		} finally {
			try { await handlers.get("session_shutdown")?.(); }
			finally { await workspace.dispose(); }
		}
		for (const file of staged) await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
	} finally { await server.dispose(); }
});
