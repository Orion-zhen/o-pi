import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { configureModel } from "../../../helpers/model-fixture.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";
import { startModelServer } from "../../../helpers/model-server.ts";
import { openTestSession } from "../../../helpers/session.ts";

const temp = useTempDir("opi-nested-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");

it("脚本读取失败后可继续查找文件，预览与会话记录中的调用一致", async () => {
	setTestHome(temp.path);
	const agentDir = process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	process.env.PI_OFFLINE = "1";
	await writeFile(path.join(temp.path, "README.zh.md"), "项目说明");
	const code = 'try { await tools.read("README.md"); } catch {} return tools.find({ query: "README" });';
	const server = await startModelServer(request => request.messages.some(message => message.role === "tool")
		? { text: "done" } : { tool: "codemode", args: { code } });
	try {
		await configureModel(agentDir, server.url, "fixture", { settings: { default_tools: ["codemode", "read", "find"] } });
		const runtime = await openTestSession(SessionManager.create(temp.path));
		try {
			await runtime.session.prompt("查找项目说明文件", "followUp");
			const result = runtime.session.messages.find(message => message.role === "toolResult");
			if (!result) throw new Error("缺少脚本结果");
			const calls = result.nestedCalls?.calls;
			expect(calls).toMatchObject([{ name: "read", status: "error" }, { name: "find", status: "ok" }]);
			expect(result.details).toMatchObject({ calls: calls?.map(({ id, name, status }) => ({ id, name, status })) });
			expect(result.content).toContainEqual({ type: "text", text: expect.stringContaining("README.zh.md") });
		} finally { await runtime.dispose(); }
	} finally { await server.close(); }
});
