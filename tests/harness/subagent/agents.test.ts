import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { createEventBus, createExtensionRuntime } from "@earendil-works/pi-coding-agent";
import { loadExtensionFromFactory } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSubagentExtension } from "../../../src/harness/extensions/subagent.ts";
import { NodeNativeFileSystem } from "../../../src/harness/filesystem/platform/node/native-filesystem.ts";
import { formatAgents } from "../../../src/harness/subagent/commands.ts";
import { discoverAgents, resolveSubagentTools } from "../../../src/harness/subagent/agents.ts";
import { loadSubagentConfig } from "../../../src/harness/subagent/config.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";

let dir: string;
const agentDirEnv = "PI_CODING_AGENT_DIR";
const temp = useTempDir("o-pi-subagent-agents-");
preserveEnv(agentDirEnv, "HOME", "USERPROFILE");

beforeEach(async () => {
	dir = temp.path;
	process.env[agentDirEnv] = path.join(dir, "agent");
	setTestHome(dir);
	await mkdir(path.join(dir, "agent", "agents"), { recursive: true });
});

describe("subagent agent discovery", () => {
	it("加载用户 Agent 并解析 tools", async () => {
		await writeFile(path.join(dir, "agent", "agents", "scout.md"), agentMarkdown("scout", "Scout", "read, grep"));
		const found = await discoverAgents(dir, await loadSubagentConfig(dir));
		expect(found.agents[0]).toMatchObject({ name: "scout", tools: ["read", "grep"], source: "user" });
	});

	it.each([
		[undefined, false],
		["false", false],
		["true", true],
	] as const)("解析 fork: %s", async (forkValue, expected) => {
		const forkLine = forkValue === undefined ? "" : `fork: ${forkValue}\n`;
		await writeFile(path.join(dir, "agent", "agents", "fork.md"), `---\nname: fork\ndescription: Fork\n${forkLine}tools: read\n---\nFork body.`);

		const found = await discoverAgents(dir, await loadSubagentConfig(dir));

		expect(found.agents[0]).toMatchObject({ fork: expected, body: "Fork body." });
		expect(found.warnings.some((warning) => warning.includes("unknown frontmatter"))).toBe(false);
	});

	it.each([
		["fork: \"true\"", "string"],
		["fork: 1", "number"],
		["fork: { enabled: true }", "object"],
	])("拒绝非布尔 fork (%s)", async (line) => {
		await writeFile(path.join(dir, "agent", "agents", "bad-fork.md"), `---\nname: bad-fork\ndescription: Bad\n${line}\n---\nBody.`);

		const found = await discoverAgents(dir, await loadSubagentConfig(dir));

		expect(found.agents).toHaveLength(0);
	});

	it.each([
		["model: null", "model must be a non-empty string"],
		["timeout_ms: 0", "timeout_ms must be an integer between"],
		["retries: 6", "retries must be an integer between"],
		["tools: read, read", "tools must not contain duplicates"],
	])("在 frontmatter 边界拒绝无效可选字段 (%s)", async (line, message) => {
		await writeFile(
			path.join(dir, "agent", "agents", "invalid.md"),
			`---\nname: invalid\ndescription: Invalid\n${line}\n---\nBody.`,
		);

		const found = await discoverAgents(dir, await loadSubagentConfig(dir));

		expect(found.agents).toHaveLength(0);
		expect(found.warnings[0]).toContain(message);
	});

	it("统一解析 Agent Markdown 的执行元数据", async () => {
		await writeFile(
			path.join(dir, "agent", "agents", "worker.md"),
			"---\nname: worker\ndescription: Worker\nmodel: provider/model\ntools: read, edit\ntimeout_ms: 120000\nretries: 2\nauto_confirm: true\n---\nImplement the task.",
		);

		const found = await discoverAgents(dir, await loadSubagentConfig(dir));

		expect(found.agents[0]).toMatchObject({
			name: "worker",
			description: "Worker",
			body: "Implement the task.",
			fork: false,
			model: "provider/model",
			tools: ["read", "edit"],
			timeoutMs: 120000,
			retries: 2,
			autoConfirm: true,
		});
	});

	it("忽略用户目录和项目目录中的 .agents/agents", async () => {
		const project = path.join(dir, "project");
		await mkdir(path.join(dir, ".agents", "agents"), { recursive: true });
		await mkdir(path.join(project, ".agents", "agents"), { recursive: true });
		await writeFile(path.join(dir, ".agents", "agents", "user.md"), agentMarkdown("user", "User", "read"));
		await writeFile(path.join(project, ".agents", "agents", "project.md"), agentMarkdown("project", "Project", "read"));

		const found = await discoverAgents(project, { ...await loadSubagentConfig(dir), allowProjectAgents: true });

		expect(found.agents).toEqual([]);
	});

	it("项目 Agent 默认关闭，显式开启后加载", async () => {
		await mkdir(path.join(dir, ".pi", "agents"), { recursive: true });
		await writeFile(path.join(dir, ".pi", "agents", "project.md"), agentMarkdown("project", "Project", "read"));
		expect((await discoverAgents(dir, await loadSubagentConfig(dir))).agents.map((agent) => agent.name)).not.toContain("project");
		expect((await discoverAgents(dir, { ...await loadSubagentConfig(dir), allowProjectAgents: true })).agents.map((agent) => agent.name)).toContain("project");
	});

	it.each(["readdir", "open"] as const)("远端项目发现期间 %s 断连时报告原始错误", async operation => {
		await writeFile(path.join(dir, "agent", "agents", "same.md"), agentMarkdown("same", "User", "read"));
		const native = new NodeNativeFileSystem();
		vi.spyOn(native, "stat").mockResolvedValue(await native.stat(dir));
		vi.spyOn(native, "realpath").mockImplementation(async file => file);
		vi.spyOn(native, "readdir").mockResolvedValue([{ name: "same.md", kind: "file" }]);
		const disconnected = new Error("SSH connection closed");
		vi.spyOn(native, operation).mockRejectedValue(disconnected);
		const ssh = { workspace: { host: "fixture", root: "/repo", native }, trusted: true };
		const config = { ...await loadSubagentConfig(dir), allowProjectAgents: true, projectAgentsOverrideUser: true };

		await expect(discoverAgents(dir, config, ssh)).rejects.toBe(disconnected);
	});

	it("项目内单个超限定义只产生告警，其他 Agent 仍可用", async () => {
		const agents = path.join(dir, ".pi", "agents");
		await mkdir(agents, { recursive: true });
		await writeFile(path.join(agents, "large.md"), Buffer.alloc(1024 * 1024 + 1));
		await writeFile(path.join(agents, "valid.md"), agentMarkdown("valid", "Valid", "read"));

		const result = await discoverAgents(dir, { ...await loadSubagentConfig(dir), allowProjectAgents: true });
		expect(result.agents.map(agent => agent.name)).toEqual(["valid"]);
		expect(result.warnings).toEqual([expect.stringContaining("exceeds 1 MiB")]);
	});

	it("/run 补全在代理配置损坏时仍允许继续输入", async () => {
		const configs = path.join(dir, "agent", "configs");
		await mkdir(configs, { recursive: true });
		await writeFile(path.join(configs, "subagent.jsonc"), "{");
		await expect(loadSubagentConfig(dir)).rejects.toThrow();
		const extension = await loadExtensionFromFactory(createSubagentExtension(), dir, createEventBus(), createExtensionRuntime());
		for (const handler of extension.handlers.get("session_start") ?? []) {
			await handler({ type: "session_start", reason: "resume" }, { cwd: dir });
		}

		await expect(extension.commands.get("run")?.getArgumentCompletions?.("scout")).resolves.toBeNull();
	});

	it("同名默认用户 Agent 胜出，固定配置可允许项目覆盖", async () => {
		await writeFile(path.join(dir, "agent", "agents", "same.md"), agentMarkdown("same", "User", "read"));
		await mkdir(path.join(dir, ".pi", "agents"), { recursive: true });
		await writeFile(path.join(dir, ".pi", "agents", "same.md"), agentMarkdown("same", "Project", "read, grep"));
		const base = { ...await loadSubagentConfig(dir), allowProjectAgents: true };
		expect((await discoverAgents(dir, base)).agents.find((agent) => agent.name === "same")?.description).toBe("User");
		expect((await discoverAgents(dir, { ...base, projectAgentsOverrideUser: true })).agents.find((agent) => agent.name === "same")?.description).toBe("Project");
	});

	it("实际传递工具取配置与 registered tools 的交集", async () => {
		await writeFile(path.join(dir, "agent", "agents", "worker.md"), agentMarkdown("worker", "Worker", "read, grep, made_up, edit"));
		const agent = (await discoverAgents(dir, await loadSubagentConfig(dir))).agents[0];
		if (agent === undefined) throw new Error("worker agent was not discovered");
		expect(resolveSubagentTools(agent, await loadSubagentConfig(dir), ["read", "edit", "subagent"])).toEqual(["read", "edit"]);
	});

	it("/agents 展示 registered tools 交集", async () => {
		await writeFile(path.join(dir, "agent", "agents", "worker.md"), agentMarkdown("worker", "Worker", "read, write"));
		const found = await discoverAgents(dir, await loadSubagentConfig(dir));
		const text = formatAgents(found.agents, await loadSubagentConfig(dir), ["read", "write"], {
			model: "test/model",
			tools: ["read", "write"],
			cwd: dir,
		});
		expect(text).toContain("tools: read, write");
		expect(text).toContain("write: yes");
	});

	it("/agents 对 fork 展示父会话最终配置而非声明", async () => {
		await writeFile(
			path.join(dir, "agent", "agents", "forker.md"),
			"---\nname: forker\ndescription: Forker\nfork: true\nmodel: ignored/model\ntools: write\n---\nBody.",
		);
		const found = await discoverAgents(dir, await loadSubagentConfig(dir));

		const text = formatAgents(found.agents, await loadSubagentConfig(dir), ["write", "read", "subagent"], {
			model: "parent/model",
			tools: ["read", "subagent"],
			cwd: dir,
		});

		expect(text).toContain("mode: fork");
		expect(text).toContain("model: parent/model");
		expect(text).toContain("tools: read, subagent");
		expect(text).toContain(`cwd: ${dir}`);
		expect(text).not.toContain("ignored/model");
	});

	it("缺少 tools 使用只读默认，缺少 name 拒绝", async () => {
		await writeFile(path.join(dir, "agent", "agents", "a.md"), `---\nname: a\ndescription: A\n---\nbody`);
		await writeFile(path.join(dir, "agent", "agents", "bad.md"), `---\ndescription: Bad\n---\nbody`);
		const found = await discoverAgents(dir, await loadSubagentConfig(dir));
		expect(found.agents.find((agent) => agent.name === "a")?.tools).toEqual(["read", "grep", "find", "ls"]);
		expect(found.warnings.some((warning) => warning.includes("name is required"))).toBe(true);
	});

	it.skipIf(process.platform === "win32")("拒绝项目 Agent 符号链接逃逸", async () => {
		const outside = path.join(dir, "outside.md");
		await writeFile(outside, agentMarkdown("outside", "Outside", "read"));
		await mkdir(path.join(dir, ".pi", "agents"), { recursive: true });
		await symlink(outside, path.join(dir, ".pi", "agents", "outside.md"));
		const found = await discoverAgents(dir, { ...await loadSubagentConfig(dir), allowProjectAgents: true });
		expect(found.agents.map((agent) => agent.name)).not.toContain("outside");
	});

});

function agentMarkdown(name: string, description: string, tools: string): string {
	return `---\nname: ${name}\ndescription: ${description}\ntools: ${tools}\n---\nbody`;
}
