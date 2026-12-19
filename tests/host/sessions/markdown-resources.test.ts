import { useHostHome, disableBackground, writeModel } from "../fixtures.ts";
import { writeConfigs } from "../../helpers/configs.ts";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import { startModelServer } from "../../helpers/model-server.ts";
import { prompt } from "../../helpers/session-fixture.ts";
import { dispatchCurrent } from "../current-session.ts";
import { readDialogs, readSnapshot } from "../read-snapshot.ts";

const temp = useHostHome("opi-markdown-");

it.each([true, false])("空项目新增祖先模板后重载，信任=%s 决定命令和模型实际可见的资源", async trusted => {
	const agent = temp.agentDir, repo = path.join(temp.path, "repo"), cwd = path.join(repo, "src");
	const put = async (dir: string, name: string, body: string) => {
		const file = path.join(dir, name);
		await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, body);
	};
	const server = await startModelServer(() => ({ text: "done" }));
	const host = new AppHost(), client = host.createClient();
	try {
		await mkdir(cwd, { recursive: true }); await mkdir(path.join(repo, ".git"));
		await disableBackground(agent);
		await writeConfigs(agent, {
			model: { default_provider: "fixture", default_model: "test" },
			tools: { default_tools: ["skill"] },
			session: { cache_warming: "off" },
		});
		await writeModel(agent, server.url, "fixture", { apiKey: "test", models: [{ id: "test" }] });
		await put(agent, "prompts/check.md", "PERSONAL $1");
		await host.start(cwd);
		const commands = () => readSnapshot(client).commands.map(c => c.name);
		expect(commands()).toContain("check");
		await put(repo, ".agents/prompts/ancestor.md", "ANCESTOR");
		const pending = dispatchCurrent(client, { action: "reload" });
		try {
			await expect.poll(() => readDialogs(client)[0]?.title).toBe(`信任项目：${cwd}`);
			const dialog = readDialogs(client)[0];
			if (!dialog) throw new Error("缺少信任请求");
			await dispatchCurrent(client, { action: "dialog", id: dialog.id, value: trusted ? "仅本次信任" : "仅本次不信任" });
		} finally { if (readDialogs(client).length) await host.dispose(); await pending; }
		expect(commands().includes("ancestor")).toBe(trusted);
		await put(cwd, ".pi/configs/resources.jsonc", JSON.stringify({ prompts: ["templates", "!skip.md"] }));
		await put(cwd, ".pi/templates/sub/check.md", "PROJECT $1 ${2:-default}");
		await put(cwd, ".pi/templates/skip.md", "DISABLED");
		await put(repo, ".pi/skills/old/SKILL.md", "---\nname: old\ndescription: SCOPE_MARKER\n---\nSKILL_BODY");
		await dispatchCurrent(client, { action: "reload" });
		expect(commands()).not.toContain("skip");
		expect(commands().includes("skill:old")).toBe(trusted);
		await dispatchCurrent(client, prompt('/check "two words"'));
		const messages = server.requests.at(-1)?.messages;
		expect(messages?.at(-1)?.content).toEqual([{ type: "text", text: trusted ? "PROJECT two words default" : "PERSONAL two words" }]);
		expect(JSON.stringify(messages).includes("SCOPE_MARKER")).toBe(trusted);
		expect(JSON.stringify(messages)).not.toContain("SKILL_BODY");
		await rm(path.join(repo, ".pi/skills"), { recursive: true });
		await dispatchCurrent(client, { action: "reload" });
		expect(commands()).not.toContain("skill:old");
	} finally { await host.dispose(); await server.close(); }
});
