import { writeConfigs } from "../../../../helpers/configs.ts";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { AppHost } from "../../../../../src/harness/runtime/host/host.ts";
import { prepareRemoteSessionDir, remoteSessionStorageKey } from "../../../../../src/harness/workspace/remote/session-state/directory.ts";
import { startModelServer } from "../../../../helpers/model-server.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../../helpers/lifecycle.ts";
import { startTestSshd } from "../../../../helpers/sshd.ts";
import { prompt } from "../../../../helpers/session-fixture.ts";
import { dispatchCurrent, queryCurrent } from "../current-session.ts";
import { readSnapshot } from "../read-snapshot.ts";

const temp = useTempDir("opi-remote-child-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");

it.runIf(process.env.OPI_TEST_SSHD === "1")("SSH 子任务读取远端子目录，宿主保存独立历史，断线重连不改变执行位置", async () => {
	setTestHome(temp.path);
	const agentDir = process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	process.env.PI_OFFLINE = "1";
	const sshd = await startTestSshd();
	const target = { protocol: "ssh", authority: "fixture", path: sshd.root } as const;
	const location = `ssh://fixture${sshd.root}`;
	const services = ["mcp__remote__host_marker", "mcp__global__host_marker"];
	const server = await startModelServer(req => {
		const child = JSON.stringify(req.messages.findLast(m => m.role === "user")).includes("child-task");
		if (req.messages.at(-1)?.role === "tool") {
			const next = child && services[req.messages.filter(m => m.role === "tool").length - 1];
			return next ? { tool: next, args: {} } : { text: child ? "child-done" : "parent-done" };
		}
		return child ? { tool: "read", args: { path: "input.txt" } } : { tool: "subagent", args: { cwd: "src", task: "child-task" } };
	});
	const host = new AppHost().createClient();
	try {
		const childDir = path.join(sshd.root, "src");
		const state = await prepareRemoteSessionDir(agentDir, target);
		const childState = await prepareRemoteSessionDir(agentDir, { ...target, path: childDir });
		for (const [dir, marker] of [[state, "HOST_ONLY"], [childState, "HOST_CHILD_ONLY"], [sshd.root, "REMOTE_MAIN"], [childDir, "REMOTE_CHILD"]] as const) {
			await mkdir(path.join(dir, ".pi"), { recursive: true });
			await writeFile(path.join(dir, "AGENTS.md"), marker);
			await writeFile(path.join(dir, ".pi/SYSTEM.md"), `${marker}_ROLE`);
			await writeFile(path.join(dir, "input.txt"), `${marker}_FILE`);
		}
		await mkdir(path.join(agentDir, "configs"));
		for (const name of ["auto-title", "discord-presence"]) await writeFile(path.join(agentDir, "configs", `${name}.jsonc`), '{"enabled":false}');
		await writeFile(path.join(agentDir, "AGENTS.md"), "PERSONAL_RULE");
		await writeConfigs(agentDir, {
			resources: { default_project_trust: "always" },
			model: { default_provider: "fixture", default_model: "test" },
		});
		await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions",
			apiKey: "fixture", baseUrl: server.url, models: [{ id: "test" }] } } }));
		await writeConfigs(path.join(sshd.root, ".pi"), { tools: { default_tools: ["read", "subagent"] } });
		const script = path.resolve("tests/helpers/slow-mcp.mjs");
		const command = { command: process.execPath, args: [script, script], exposure: "direct" };
		await writeFile(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { global: command } }));
		for (const dir of [sshd.root, childDir]) {
			await writeFile(path.join(dir, ".pi/mcp.json"), JSON.stringify({ mcpServers: { remote: command } }));
		}
		await host.host.start(location);
		await dispatchCurrent(host, prompt("parent-secret"));
		expect(server.requests).toHaveLength(6);
		const [parent, child, result, remote, global, reply] = server.requests;
		expect(JSON.stringify(parent?.messages)).toContain("REMOTE_MAIN_ROLE");
		expect(child?.tools?.map(t => t.function.name).sort()).toEqual([...services, "read"].sort());
		const content = JSON.stringify(child?.messages);
		for (const marker of ["PERSONAL_RULE", "REMOTE_CHILD_ROLE", "child-task", childDir]) expect(content).toContain(marker);
		expect(content).not.toContain("parent-secret");
		expect(JSON.stringify(server.requests)).not.toContain("HOST_");
		expect(JSON.stringify(result?.messages.at(-1))).toContain("REMOTE_CHILD_FILE");
		expect(JSON.stringify(remote?.messages.at(-1))).toContain(`cwd: ${childDir}, home: ${sshd.dir}`);
		expect(JSON.stringify(global?.messages.at(-1))).toContain(`host profile: ${agentDir}`);
		expect(JSON.stringify(reply?.messages.at(-1))).toContain("child-done");
		const runs = path.join(agentDir, "subagent-runs", remoteSessionStorageKey(target));
		const [file] = await readdir(runs);
		if (!file) throw new Error("子任务未写入父工作区的历史目录");
		expect(await readFile(path.join(runs, file), "utf8")).not.toContain("parent-secret");
		const id = readSnapshot(host).sessionId;
		await host.selected?.execution?.remote?.dispose();
		await expect(dispatchCurrent(host, prompt("!touch host-leak"))).rejects.toThrow();
		await expect(readFile(path.join(state, "host-leak"))).rejects.toMatchObject({ code: "ENOENT" });
		await dispatchCurrent(host, { action: "workspace", path: location });
		expect(readSnapshot(host).sessionId).toBe(id);
		await dispatchCurrent(host, prompt("!pwd"));
		expect(readSnapshot(host).messages.at(-1)).toMatchObject({ role: "bashExecution", output: `${sshd.root}\n` });
		const page = await queryCurrent(host, { query: "subagentTranscript", runId: path.basename(file, ".jsonl"), offset: 0 });
		expect(page.live).toBe(false);
		expect(JSON.stringify(page.messages)).toContain("child-done");
	} finally {
		await host.host.dispose();
		await server.close();
		await sshd.dispose();
	}
}, 25000);
