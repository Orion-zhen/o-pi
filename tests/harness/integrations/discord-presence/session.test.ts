import type { AssistantMessageEvent, ToolCall } from "@earendil-works/pi-ai";
import { assistant } from "../../../helpers/transcript-fixtures.ts";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DiscordPresenceCoordinatorClient } from "../../../../src/harness/integrations/discord-presence/coordinator/client.ts";
import { presenceCommand, presenceMessageUpdate } from "../../../../src/harness/integrations/discord-presence/session.ts";
import { hostSite } from "../../../../src/harness/workspace/site.ts";
import { DiscordPresenceService } from "../../../../src/harness/integrations/discord-presence/service.ts";
import { useTestConfigs, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-presence-session-");
useTestConfigs();
const coordinator = DiscordPresenceCoordinatorClient.prototype;
const startedAt = Math.floor(performance.timeOrigin);

beforeEach(async () => {
	await mkdir(path.join(temp.path, ".pi", "configs"), { recursive: true });
	vi.spyOn(coordinator, "activate").mockResolvedValue(undefined);
	vi.spyOn(coordinator, "deactivate").mockResolvedValue(undefined);
	vi.spyOn(coordinator, "request").mockImplementation(() => {});
	vi.spyOn(coordinator, "getStatus").mockReturnValue("connected");
});
afterEach(() => { vi.restoreAllMocks(); });

function configure(config: object) {
	return writeFile(path.join(temp.path, ".pi", "configs", "discord-presence.jsonc"), JSON.stringify(config));
}

function runtime() {
	const notify = vi.fn();
	const ctx = { cwd: temp.path, model: { id: "gpt", name: "GPT" }, sessionName: "Session" };
	const service = new DiscordPresenceService(ctx, hostSite);
	const command = presenceCommand(service);
	return {
		notify, service, session: ctx, complete: command.getArgumentCompletions,
		start: () => service.reload(),
		turn() { service.onTurnStart(); },
		settle() { service.onAgentSettled(); },
		command: (args: string) => command.handler(args, { ui: { notify } }),
	};
}

const latest = () => vi.mocked(coordinator.request).mock.lastCall?.[0];

it("交互会话从流式编辑到执行结束，重载保留活动，切换档位后按订阅发布", async () => {
	await configure({ profile: "detailed", profiles: { detailed: { state: "{session} · {model}" } } });
	const pi = runtime();
	await pi.start();
	expect(coordinator.activate).toHaveBeenCalledWith(expect.anything(), startedAt, expect.objectContaining({ details: `Waiting in ${path.basename(temp.path)}` }));
	pi.turn();
	const call: ToolCall = { type: "toolCall", id: "edit-1", name: "edit", arguments: {} };
	const stream = (event: Extract<AssistantMessageEvent, { contentIndex: number }>) => presenceMessageUpdate(pi.service, {
		type: "message_update", message: event.partial, assistantMessageEvent: event,
	});
	stream({ type: "toolcall_start", contentIndex: 0, partial: assistant([call], "pending") });
	const args = { path: "src/main.ts", edits: [{ old: "before", new: "after" }] };
	const prefix = '{"path":"src/ma';
	stream({ type: "toolcall_delta", contentIndex: 0, delta: prefix, partial: assistant([{ ...call, arguments: { path: "src/ma" } }], "pending") });
	expect(latest()?.details).toBe("Editing");
	const reload = pi.command("reload");
	pi.session.model = { id: "next", name: "provider/Next" };
	pi.session.sessionName = "Renamed";
	pi.service.publish();
	await reload;
	expect(vi.mocked(coordinator.activate).mock.lastCall?.[2]).toMatchObject({ details: "Editing", state: "Renamed · Next" });
	const completed = { ...call, arguments: args };
	const partial = assistant([completed], "pending");
	stream({ type: "toolcall_delta", contentIndex: 0, delta: JSON.stringify(args).slice(prefix.length), partial });
	expect(latest()?.details).toBe("Editing main.ts");
	stream({ type: "toolcall_end", contentIndex: 0, toolCall: completed, partial });
	pi.service.onToolStart(call.id, call.name, args);

	expect(latest()).toMatchObject({ details: "Editing main.ts", state: "Renamed · Next" });
	expect(pi.complete("profile m")).toEqual([{ label: "profile minimal", value: "profile minimal" }]);
	const published = vi.mocked(coordinator.request).mock.calls.length;
	await pi.command("profile minimal");
	expect(coordinator.request).toHaveBeenCalledTimes(published);
	pi.service.onToolEnd(call.id);
	expect(latest()?.details).toBe("Thinking");
	pi.settle();
	expect(latest()?.details).toBe("Waiting for input");
	expect(latest()).not.toHaveProperty("startTimestamp");
	await pi.command("status");
	expect(pi.notify).toHaveBeenLastCalledWith("Discord presence: on; profile=minimal; connection=connected", "info");
	await pi.service.shutdown();
	expect(coordinator.deactivate).toHaveBeenCalledOnce();
});

it("临时开关和重载不重置进程计时，新会话重新使用配置档位", async () => {
	const first = runtime();
	await first.start();
	await first.command("off");
	await first.command("reload");
	expect(first.notify).toHaveBeenLastCalledWith("Discord presence: off; profile=standard; connection=disabled", "info");
	expect(coordinator.activate).toHaveBeenCalledTimes(1);
	first.turn();
	const enabling = first.command("on");
	first.settle();
	await enabling;
	expect(vi.mocked(coordinator.activate).mock.lastCall?.[2]?.details).toBe("Idle");
	await first.command("reload");
	await first.command("profile minimal");
	await first.service.shutdown();
	const next = runtime();
	await next.start();
	await next.command("status");
	expect(next.notify).toHaveBeenLastCalledWith("Discord presence: on; profile=standard; connection=connected", "info");
	const activations = vi.mocked(coordinator.activate).mock.calls.map(([, joined, activity]) => [joined, activity?.startTimestamp]);
	expect(activations).toEqual(Array(4).fill([startedAt, startedAt]));
	await next.service.shutdown();
});

it("临时开启后重载无效配置仍使用旧档位，修复配置后回退到新的默认档位", async () => {
	const focus = { details: { reading: "Reviewing {file}" }, state: "{project}", show_elapsed: true };
	await configure({ enabled: false, profiles: { focus } });
	const pi = runtime();
	await pi.start();
	await pi.command("profile focus");
	await pi.command("on");
	await configure({ enabled: false, application_id: "" });
	await expect(pi.command("reload")).rejects.toThrow("application_id");
	pi.turn();
	pi.service.onToolStart("read-1", "read", { path: "src/main.ts" });
	expect(latest()?.details).toBe("Reviewing main.ts");
	await configure({ enabled: false, profile: "detailed" });
	await pi.command("reload");
	expect(pi.notify).toHaveBeenLastCalledWith("Discord presence: on; profile=detailed; connection=connected", "info");
	expect(vi.mocked(coordinator.activate).mock.lastCall?.[2]?.details).toBe("Reading main.ts");
	await pi.service.shutdown();
});
