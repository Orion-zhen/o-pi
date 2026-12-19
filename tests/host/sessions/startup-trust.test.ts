import { useHostHome } from "../fixtures.ts";
import { writeConfigs } from "../../helpers/configs.ts";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import { dispatchCurrent, queryCurrent } from "../current-session.ts";
import { ProjectTrustStore } from "../../../src/harness/workspace/trust/store.ts";
import { readDialogs, readSnapshot } from "../read-snapshot.ts";

const temp = useHostHome("opi-gui-trust-", ".pi/agent");

it.each(["拒绝", "停止", "关闭"])("启动信任请求对后来连接的客户端可见，%s不授予信任", async choice => {
	const gui = new AppHost();
	const initial = path.join(temp.path, "trust-start");
	const agentDir = temp.agentDir;
	await mkdir(path.join(initial, ".pi"), { recursive: true });
	await writeFile(path.join(initial, ".pi", "SYSTEM.md"), "TRUSTED_ONLY");
	await writeFile(path.join(initial, "AGENTS.md"), "STARTUP_INSTRUCTIONS");
	await writeConfigs(agentDir, { resources: { default_project_trust: "ask" } });
	try {
		const starting = gui.start(initial);
		await expect.poll(() => gui.initial?.activity.state).toBe("waiting");
		const client = gui.createClient();
		await expect.poll(() => readDialogs(client)[0]?.title).toBe(`信任项目：${initial}`);
		if (choice === "关闭") {
			await gui.dispose();
			await starting;
			expect(gui.workspaceRoot).toBe("");
			expect(gui.sessions.size).toBe(0);
			expect(new ProjectTrustStore(agentDir).get(initial)).toBeNull();
		} else {
			const dialog = readDialogs(client)[0];
			if (!dialog) throw new Error("缺少信任对话框");
			if (choice === "停止") await dispatchCurrent(client, { action: "abort" });
			else await dispatchCurrent(client, { action: "dialog", id: dialog.id, value: "不信任项目" });
			await starting;
			expect(readDialogs(client)).toEqual([]);
			expect(new ProjectTrustStore(agentDir).get(initial)).toBe(choice === "停止" ? null : false);
			expect(readSnapshot(client).cwd).toBe(initial);
			const text = await queryCurrent(client, { query: "systemPrompt" });
			expect(text).toContain("STARTUP_INSTRUCTIONS");
			expect(text).not.toContain("TRUSTED_ONLY");
		}
	} finally { await gui.dispose(); }
});
