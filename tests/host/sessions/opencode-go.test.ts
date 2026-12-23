import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import { bindRequests } from "../../../src/protocol/connection.ts";
import { RETRY_APPROVAL_REVIEW } from "../../../src/protocol/dialogs.ts";
import { writeConfigs } from "../../helpers/configs.ts";
import { startModelServer } from "../../helpers/model-server.ts";
import { currentSession } from "../current-session.ts";
import { disableBackground, isolateTemp, sessionFile, singleDialog, useHostHome, writeModel } from "../fixtures.ts";
import { readDialogs } from "../read-snapshot.ts";

const temp = useHostHome("opi-opencode-go-");

it("OpenCode Go 的审批、重试和标题沿用会话标识，失败时保留服务端原因", async () => {
	const cwd = join(temp.path, "work");
	await mkdir(cwd);
	await isolateTemp(temp.path);
	await disableBackground(temp.agentDir);
	await writeConfigs(temp.agentDir, {
		resources: { default_project_trust: "never" },
		model: { default_provider: "opencode-go", default_model: "test" },
	});
	await writeFile(join(temp.agentDir, "configs/approval-gate.jsonc"), JSON.stringify({
		ai_review: { enabled: true }, tools: { write: { default_action: "ask" } },
	}));
	const sessions = new Set<string | string[] | undefined>();
	let attempts = 0;
	const server = await startModelServer((request, headers) => {
		sessions.add(headers["x-opencode-session"]);
		if (!request.tools) return { text: "写入检查结果" };
		if (request.tools.some(tool => tool.function.name === "submit_review")) {
			if (++attempts === 1) throw new Error("OpenCode Go temporarily unavailable");
			return { tool: "submit_review", args: { decision: "allow", reason: "符合请求" } };
		}
		return request.messages.at(-1)?.role === "user" ? { tool: "write", args: { path: "result", content: "done" } } : { text: "完成" };
	});
	const host = new AppHost();
	try {
		await writeModel(temp.agentDir, server.url, "opencode-go", { models: [{ id: "test" }] });
		const client = host.createClient();
		const { dispatch, send, snapshot } = currentSession(() => client);
		await host.start(cwd);
		const sessionId = snapshot().sessionId;
		const task = send("写入结果");
		const { id } = await singleDialog(client);
		await expect.poll(() => readDialogs(client)[0]).toMatchObject({ stage: { review: {
			kind: "unavailable", retryable: true, error: expect.stringContaining("OpenCode Go temporarily unavailable"),
		} } });
		await dispatch({ action: "dialog", id, value: RETRY_APPROVAL_REVIEW });
		await expect.poll(() => readDialogs(client)[0]).toMatchObject({ stage: { review: { kind: "ready", decision: "allow" } } });
		await dispatch({ action: "dialog", id, value: "Allow once" });
		await task;
		await bindRequests(client).global.dispatch({ action: "autoTitleSession", path: sessionFile(client) });
		expect(snapshot().name).toBe("写入检查结果");
		expect(sessions).toEqual(new Set([sessionId]));
	} finally { await host.dispose(); await server.close(); }
});
