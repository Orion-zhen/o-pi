import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { CODEX_SPEED_ENTRY, getCodexSpeed } from "../../../src/harness/models/codex-speed/state.ts";
import { forkSession, newSessionFrom } from "../../../src/harness/runtime/navigation.ts";
import { appendPiReplacement } from "../../helpers/session-manager.ts";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";
import { openTestSession } from "../../helpers/session.ts";

const temp = useTempDir("opi-navigation-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");

it("新建继承当前模型偏好，分支沿用起点的偏好并按位置取回用户原文", async () => {
	setTestHome(temp.path);
	const cwd = temp.path;
	const agent = join(cwd, "agent");
	process.env.PI_CODING_AGENT_DIR = agent;
	process.env.PI_OFFLINE = "1";
	await mkdir(join(agent, "configs"), { recursive: true });
	await writeFile(join(agent, "configs", "discord-presence.jsonc"), '{"enabled":false}');
	await writeFile(join(agent, "models.json"), JSON.stringify({ providers: {
		openai: { api: "openai-completions", apiKey: "fixture", models: [{ id: "fixture", reasoning: true }] },
	} }), { mode: 0o600 });

	let history = SessionManager.create(cwd);
	history.appendModelChange("openai", "fixture");
	history.appendThinkingLevelChange("low");
	history.appendCustomEntry(CODEX_SPEED_ENTRY, "fast");
	const first = history.appendMessage({ role: "user", timestamp: 1, content: "旧问题" });
	const second = history.appendMessage({ role: "user", timestamp: 2, content: [
		{ type: "text", text: "原" }, { type: "text", text: "文" },
	] });
	appendPiReplacement(history, second.id, "替换内容");
	history = SessionManager.open(history.getSessionFile());
	history.appendCustomEntry(CODEX_SPEED_ENTRY, "ultrafast");
	const file = history.getSessionFile();
	const source = { file, cwd, sdkCwd: cwd };
	const runtime = await openTestSession(history);
	try {
		const { session } = runtime;
		session.setThinkingLevel("high");
		const next = newSessionFrom(source, session);
		expect(next.manager.buildSessionProjection()).toMatchObject({
			model: { provider: "openai", modelId: "fixture" }, thinkingLevel: "high", messages: [],
		});
		expect(getCodexSpeed("openai", next.manager.getBranch())).toBe("ultrafast");

		const before = forkSession(source, session, second.id);
		expect(before.selectedText).toBe("原文");
		expect(before.manager.buildSessionProjection()).toMatchObject({ thinkingLevel: "low", messages: [first.message] });
		expect(getCodexSpeed("openai", before.manager.getBranch())).toBe("fast");
		const at = forkSession(source, session, second.id, "at");
		expect(at.selectedText).toBeUndefined();
		expect(at.manager.buildSessionProjection().messages).toEqual([first.message, second.message]);
		expect(SessionManager.open(file).getEntries()).toEqual(history.getEntries());
	} finally { await runtime.dispose(); }
});
