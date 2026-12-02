import { writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DiscordPresenceCoordinatorClient } from "../../../src/harness/discord-presence/coordinator-client.ts";
import discordPresenceExtension from "../../../src/harness/extensions/discord-presence.ts";
import { hostSite } from "../../../src/harness/workspace/site.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-presence-session-");
const coordinator = DiscordPresenceCoordinatorClient.prototype;
const startedAt = Math.floor(performance.timeOrigin);

beforeEach(() => {
	vi.stubEnv("PI_DISCORD_PRESENCE_CONFIG", path.join(temp.path, "user.jsonc"));
	vi.stubEnv("PI_DISCORD_PRESENCE_PROJECT_CONFIG", path.join(temp.path, "project.jsonc"));
	vi.spyOn(coordinator, "activate").mockResolvedValue(undefined);
	vi.spyOn(coordinator, "deactivate").mockResolvedValue(undefined);
	vi.spyOn(coordinator, "request").mockImplementation(() => {});
	vi.spyOn(coordinator, "getStatus").mockReturnValue("connected");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

function configure(config: object) {
	return writeFile(path.join(temp.path, "project.jsonc"), JSON.stringify(config));
}

function runtime(hasUI = true) {
	const notify = vi.fn();
	let idle = true;
	const ctx = { cwd: temp.path, hasUI, model: { id: "gpt", name: "GPT" }, isIdle: () => idle,
		sessionManager: { getSessionName: () => "Session" }, ui: { notify } };
	let complete: Parameters<ExtensionAPI["registerCommand"]>[1]["getArgumentCompletions"];
	const { handlers, commands } = registerExtension(pi => discordPresenceExtension({ ...pi,
		registerCommand(name, options) { complete = options.getArgumentCompletions; pi.registerCommand(name, options); },
	}, hostSite));
	return {
		notify, complete: (prefix: string) => complete?.(prefix),
		emit(type: string, fields: object = {}) {
			if (type === "turn_start") idle = false;
			if (type === "agent_settled") idle = true;
			return handlers.get(type)?.({ type, ...fields }, ctx);
		},
		command: (args: string) => commands.get("presence")?.(args, ctx),
	};
}

const latest = () => vi.mocked(coordinator.request).mock.lastCall?.[0];

it("交互会话从流式编辑到执行结束，重载保留活动，切换档位后按订阅发布", async () => {
	await configure({ profile: "detailed", profiles: { detailed: { state: "{session} · {model}" } } });
	const pi = runtime();
	await pi.emit("session_start", { reason: "startup" });
	expect(coordinator.activate).toHaveBeenCalledWith(expect.anything(), startedAt, expect.objectContaining({ details: `Waiting in ${path.basename(temp.path)}` }));
	await pi.emit("turn_start");
	const call = { type: "toolCall", id: "edit-1", name: "edit", arguments: {} };
	const stream = (block: typeof call, event: object) => {
		const message = { role: "assistant", timestamp: 1, content: [block] };
		return pi.emit("message_update", { message, assistantMessageEvent: { contentIndex: 0, partial: message, ...event } });
	};
	await stream(call, { type: "toolcall_start" });
	const args = { path: "src/main.ts", edits: [{ old: "before", new: "after" }] };
	const prefix = '{"path":"src/ma';
	await stream({ ...call, arguments: { path: "src/ma" } }, { type: "toolcall_delta", delta: prefix });
	expect(latest()?.details).toBe("Editing");
	await pi.command("reload");
	const completed = { ...call, arguments: args };
	await stream(completed, { type: "toolcall_delta", delta: JSON.stringify(args).slice(prefix.length) });
	expect(latest()?.details).toBe("Editing main.ts");
	await stream(completed, { type: "toolcall_end", toolCall: completed });
	await pi.emit("tool_execution_start", { toolCallId: call.id, toolName: call.name, args });
	expect(latest()?.details).toBe("Editing main.ts");
	await pi.emit("model_select", { model: { id: "next", name: "provider/Next" } });
	await pi.emit("session_info_changed", { name: "Renamed" });
	expect(latest()).toMatchObject({ details: "Editing main.ts", state: "Renamed · Next" });
	expect(pi.complete("profile m")).toEqual([{ label: "profile minimal", value: "profile minimal" }]);
	const published = vi.mocked(coordinator.request).mock.calls.length;
	await pi.command("profile minimal");
	expect(coordinator.request).toHaveBeenCalledTimes(published);
	await pi.emit("tool_execution_end", { toolCallId: call.id });
	expect(latest()?.details).toBe("Thinking");
	await pi.emit("agent_settled");
	expect(latest()?.details).toBe("Waiting for input");
	expect(latest()).not.toHaveProperty("startTimestamp");
	await pi.command("status");
	expect(pi.notify).toHaveBeenLastCalledWith("Discord presence: on; profile=minimal; connection=connected", "info");
	await pi.emit("session_shutdown", { reason: "quit" });
	expect(coordinator.deactivate).toHaveBeenCalledOnce();
});

it("无交互界面的会话不加入协调组，也不发布活动", async () => {
	const pi = runtime(false);
	await pi.emit("session_start");
	await pi.emit("turn_start");
	await pi.emit("agent_settled");
	await pi.emit("session_shutdown");
	expect(coordinator.activate).not.toHaveBeenCalled();
	expect(coordinator.request).not.toHaveBeenCalled();
});

it("临时开关和重载不重置进程计时，新会话重新使用配置档位", async () => {
	const first = runtime();
	await first.emit("session_start", { reason: "startup" });
	await first.command("off");
	await first.command("reload");
	expect(first.notify).toHaveBeenLastCalledWith("Discord presence: off; profile=standard; connection=disabled", "info");
	expect(coordinator.activate).toHaveBeenCalledTimes(1);
	await first.command("on");
	await first.command("reload");
	await first.command("profile minimal");
	await first.emit("session_shutdown", { reason: "new" });
	const next = runtime();
	await next.emit("session_start", { reason: "new" });
	await next.command("status");
	expect(next.notify).toHaveBeenLastCalledWith("Discord presence: on; profile=standard; connection=connected", "info");
	const activations = vi.mocked(coordinator.activate).mock.calls.map(([, joined, activity]) => [joined, activity?.startTimestamp]);
	expect(activations).toEqual(Array(4).fill([startedAt, startedAt]));
	await next.emit("session_shutdown");
});

it("临时开启后重载无效配置仍使用旧档位，修复配置后回退到新的默认档位", async () => {
	const focus = { details: { reading: "Reviewing {file}" }, state: "{project}", show_elapsed: true };
	await configure({ enabled: false, profiles: { focus } });
	const pi = runtime();
	await pi.emit("session_start");
	await pi.command("profile focus");
	await pi.command("on");
	await configure({ enabled: false, application_id: "" });
	await expect(pi.command("reload")).rejects.toThrow("application_id");
	await pi.emit("turn_start");
	await pi.emit("tool_execution_start", { toolCallId: "read-1", toolName: "read", args: { path: "src/main.ts" } });
	expect(latest()?.details).toBe("Reviewing main.ts");
	await configure({ enabled: false, profile: "detailed" });
	await pi.command("reload");
	expect(pi.notify).toHaveBeenLastCalledWith("Discord presence: on; profile=detailed; connection=connected", "info");
	expect(vi.mocked(coordinator.activate).mock.lastCall?.[2]?.details).toBe("Reading main.ts");
	await pi.emit("session_shutdown");
});
