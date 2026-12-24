import { useHostHome, disableBackground, isolateTemp, requireWriteApproval, sessionFile, expectMissing, writeModel } from "../fixtures.ts";
import { writeConfigs } from "../../helpers/configs.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { readTelemetryDirectory } from "../../../src/harness/observability/telemetry/report/read.ts";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { NESTED_MUTATION_ENTRY } from "../../../src/harness/session/history/nested-mutation.ts";
import { AppHost } from "../../../src/host/app-host.ts";
import { bindRequests } from "../../../src/protocol/connection.ts";
import { startModelServer } from "../../helpers/model-server.ts";
import { prompt } from "../../helpers/session-fixture.ts";
import { dispatchCurrent } from "../current-session.ts";
import { readDialogs, readSnapshot } from "../read-snapshot.ts";

const temp = useHostHome("opi-gui-script-");

it.each(["Allow once", "Deny", "abort", "timeout"])("脚本读取后等待写入审批：%s", async choice => {
	const dir = temp.agentDir, cwd = path.join(temp.path, "work");
	await mkdir(cwd);
	// 工作区不在工具的临时目录内，写入必须经过配置的审批。
	await isolateTemp(temp.path);
	await writeFile(path.join(cwd, "source"), "SOURCE_BYTES\n");
	const output = path.join(cwd, "target");
	await disableBackground(dir);
	await requireWriteApproval(dir);
	await writeConfigs(dir, {
		resources: { default_project_trust: "never" },
		model: { default_provider: "fixture", default_model: "test" },
		tools: { default_tools: ["codemode", "read", "write", "subagent", "skill"] },
		session: { compaction: { enabled: false } },
	});
	const code = (choice === "timeout" ? '// @options: {"timeout_ms":1500}\n' : "") + `
		const declaration = await api("read");
		if (!declaration.includes("read(args:") || ALL_TOOLS.some(t => ["skill", "subagent", "codemode"].includes(t.name))) throw Error("bad script directory");
		const s = await tools.read("source");
		await tools.write({path:"target", text:s}); text("copied");`;
	const server = await startModelServer(req => req.messages.some(m => m.role === "tool") ? { text: "done" } : { tool: "codemode", args: { code } });
	let gui = new AppHost();
	try {
		await writeModel(dir, server.url, "fixture", { models: [{ id: "test" }] });
		let client = gui.createClient();
		await gui.start(cwd);
		const task = dispatchCurrent(client, prompt("复制文件"));
		await expect.poll(() => readDialogs(client)[0]).toMatchObject({ kind: "toolApproval", approval: { tool: "write" } });
		const dialog = readDialogs(client)[0];
		if (!dialog) throw new Error("缺少写入审批");
		expect(server.requests[0]?.tools?.map(t => t.function.name)).toEqual(expect.arrayContaining(["codemode", "skill", "subagent"]));
		expect(server.requests[0]?.tools?.some(t => ["write", "read"].includes(t.function.name))).toBe(false);
		await expectMissing(output);
		if (choice === "abort") await dispatchCurrent(client, { action: "abort" });
		else if (choice !== "timeout") await dispatchCurrent(client, { action: "dialog", id: dialog.id, value: choice });
		await task;
		expect(readDialogs(client)).toEqual([]);
		if (choice !== "Allow once") {
			await expectMissing(output);
			if (choice === "timeout") expect(server.requests.at(-1)?.messages.findLast(m => m.role === "tool")?.content).toContain("timed out");
			if (choice === "Deny") expect(server.requests.at(-1)?.messages.findLast(m => m.role === "tool")?.content).toContain("User denied");
			return;
		}
		expect(await readFile(output, "utf8")).toContain("SOURCE_BYTES");
		const result = server.requests.at(-1)?.messages.findLast(m => m.role === "tool");
		expect(result?.content).toContain("copied");
		expect(result?.content).not.toContain("SOURCE_BYTES");
		const file = sessionFile(client);
		await gui.dispose();
		expect(SessionManager.open(file).getBranch().filter(entry => entry.type === "custom" && entry.customType === NESTED_MUTATION_ENTRY)).toHaveLength(1);
		const { records, invalid_lines } = await readTelemetryDirectory();
		expect(invalid_lines).toBe(0);
		expect(records.filter(r => r.type === "call")).toMatchObject([
			{ tool: "read", call_id: "call-1/1", parent_call_id: "call-1", repair: { status: "repaired" }, status: "success" },
			{ tool: "write", call_id: "call-1/2", parent_call_id: "call-1", repair: { status: "repaired" }, status: "success" },
			{ tool: "codemode", call_id: "call-1", status: "success" },
		]);
		gui = new AppHost(); client = gui.createClient();
		await gui.start(cwd);
		await bindRequests(client).global.dispatch({ action: "openSession", path: file });
		expect(readSnapshot(client).messages.find(m => m.role === "toolResult")).toMatchObject({ toolName: "codemode", nestedCalls: { calls: [
			{ id: "call-1/1", name: "read", status: "ok" },
			{ id: "call-1/2", name: "write", status: "ok", output: { preview: { details: { diff: expect.stringContaining("SOURCE_BYTES") } } } },
		] } });
	} finally { await gui.dispose(); await server.close(); }
});
