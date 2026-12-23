import "../harness/tools/approval/fixture.ts";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { AppHost } from "../../src/host/app-host.ts";
import type { ProviderConfig } from "../../src/harness/models/config/schema.ts";
import type { AppClient } from "../../src/host/client.ts";
import { bindRequests } from "../../src/protocol/connection.ts";
import type { HostEvent } from "../../src/protocol/events.ts";
import { writeConfigs } from "../helpers/configs.ts";
import { startModelServer, type ModelRequest, type ModelResponse } from "../helpers/model-server.ts";
import { storeSession } from "../helpers/session-fixture.ts";
import { currentSession } from "./current-session.ts";
import { isolateTemp, recordEvents, requireWriteApproval, useHostHome, writeModel } from "./fixtures.ts";

export const temp = useHostHome("opi-host-", ".pi/agent");
export let host: AppClient;
export let api: ReturnType<typeof bindRequests>;
export let cwd: string;
export let agentDir: string;
export let events: HostEvent[];
let server: Awaited<ReturnType<typeof startModelServer>>;
export let requests: ModelRequest[];
export let replies: {
	title: () => ModelResponse | Promise<ModelResponse>;
	review: ModelResponse;
	firstTool: ModelResponse | Promise<ModelResponse>;
};

export const { dispatch, query, snapshot, send, reload, toggle } = currentSession(() => host);
export const store = (options: Partial<Parameters<typeof storeSession>[0]> = {}) =>
	storeSession({ cwd, agentDir, provider: "gui-fixture", ...options });
export const newSession = () => dispatch({ action: "new" });
export const openSession = (path: string) => api.global.dispatch({ action: "openSession", path });
export const deleteSession = (path: string) => api.global.dispatch({ action: "deleteSession", path });
export const renameSession = (path: string, name: string) => api.global.dispatch({ action: "renameSession", path, name });
export const removeWorkspace = (path: string) => api.global.dispatch({ action: "removeWorkspace", path });
export const refreshSessions = () => api.global.dispatch({ action: "sessions" });
export const sessions = () => events.findLast(event => event.type === "sessions")?.value;
export const askBeforeWrite = () => requireWriteApproval(agentDir);

export async function configureTitles(settings: { enabled?: boolean; model?: string | null; max_messages?: number }) {
	await writeFile(path.join(agentDir, "configs/auto-title.jsonc"), JSON.stringify(settings));
	await reload();
}

export async function installProjectExtension(directory: string) {
	const extensions = path.join(directory, ".pi/extensions");
	const marker = path.join(directory, "executed.txt");
	await mkdir(extensions, { recursive: true });
	await writeFile(path.join(directory, ".pi/SYSTEM.md"), "project instructions");
	await writeFile(path.join(extensions, "project.ts"),
		`import {writeFileSync} from 'node:fs'; export default function () { writeFileSync(${JSON.stringify(marker)}, 'executed'); }`);
	return marker;
}

export function setProjectTrust(default_project_trust: "ask" | "always") {
	return writeConfigs(agentDir, { resources: { default_project_trust } });
}

export function configureProvider(options: ProviderConfig) {
	return writeModel(agentDir, server.url, "gui-fixture", options);
}

export function startHost(directory = cwd) {
	host = new AppHost().createClient();
	api = bindRequests(host);
	events = recordEvents(host);
	return host.host.start(directory);
}

export async function restartHost() {
	await host.host.dispose();
	await startHost();
}

beforeEach(async () => {
	// 工作区写入应进入审批，父子进程的临时目录都与工作区分开。
	cwd = path.join(temp.path, "workspace");
	agentDir = temp.agentDir;
	await isolateTemp(temp.path);
	await mkdir(cwd);
	replies = {
		title: () => ({ text: "检查文件并写入结果" }),
		review: { tool: "submit_review", args: { decision: "deny", reason: "只要求预览，不应写入。" } },
		firstTool: { tool: "read", args: { path: "input.txt" } },
	};
	requests = [];
	server = await startModelServer((request) => {
		// token 计数探测不含 messages，不能当作标题或压缩请求。
		if (!Array.isArray(request.messages)) return { text: "" };
		requests.push(request);
		if (!request.tools) return replies.title();
		if (request.tools.some(tool => tool.function.name === "submit_review")) return replies.review;
		const lastUser = request.messages.findLastIndex((message) => message.role === "user");
		const tools = request.messages.slice(lastUser + 1).filter((message) => message.role === "tool").length;
		if (JSON.stringify(request.messages[lastUser]?.content)?.includes("委派文件写入任务"))
			return tools ? { text: "委派完成" } : { tool: "subagent", args: { profile: "worker", task: "读取 input.txt 并写入 output.txt" } };
		if (tools === 0) return replies.firstTool;
		if (tools === 1) return { tool: "write", args: { path: "output.txt", content: "GUI SDK result\n" } };
		return { text: "GUI completed" };
	});
	await writeFile(path.join(cwd, "input.txt"), "input\n");
	await writeConfigs(agentDir, {
		resources: { default_project_trust: "never" },
		model: { default_provider: "gui-fixture", default_model: "test", default_thinking_level: "off", retry: { enabled: false } },
		session: { compaction: { enabled: false }, images: { block_images: false } },
		tools: {},
	});
	const models: ProviderConfig["models"] = ["test", "second", "third"].map(id => ({
		id,
		name: id,
		reasoning: id === "third",
		...(id === "third" && { compat: { supportsReasoningEffort: true }, thinkingLevelMap: { off: null, minimal: null } }),
		input: ["text", "image"],
		contextWindow: 128000,
		maxTokens: 4096,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	}));
	await configureProvider({ models, apiKey: "private-fixture-secret" });
	await writeFile(path.join(agentDir, "configs", "discord-presence.jsonc"), '{"enabled":false}');
	await writeFile(path.join(agentDir, "configs", "auto-title.jsonc"), '{"enabled":false,"model":null}');
	await startHost();
});
afterEach(async () => {
	try { await host?.host.dispose(); }
	finally { await server?.close(); }
});
