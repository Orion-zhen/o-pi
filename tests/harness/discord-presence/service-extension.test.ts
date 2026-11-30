import { writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostSite } from "../../../src/harness/workspace/site.ts";
import discordPresenceExtension from "../../../src/harness/extensions/discord-presence.ts";
import * as configModule from "../../../src/harness/discord-presence/config.ts";
import * as endpointModule from "../../../src/harness/discord-presence/endpoint.ts";
import { DiscordPresenceCoordinatorClient } from "../../../src/harness/discord-presence/coordinator-client.ts";
import { DiscordPresenceService } from "../../../src/harness/discord-presence/service.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";
import { enabledConfig, FakeCoordinator } from "./fixtures.ts";

const temp = useTempDir("o-pi-discord-presence-service-");
let coordinator: FakeCoordinator;

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-08-21T10:00:00Z"));
	coordinator = new FakeCoordinator();
	vi.spyOn(configModule, "loadDiscordPresenceConfig").mockResolvedValue(enabledConfig());
	const prototype = DiscordPresenceCoordinatorClient.prototype;
	vi.spyOn(prototype, "activate").mockImplementation(coordinator.activate.bind(coordinator));
	vi.spyOn(prototype, "request").mockImplementation(coordinator.request.bind(coordinator));
	vi.spyOn(prototype, "deactivate").mockImplementation(coordinator.deactivate.bind(coordinator));
	vi.spyOn(prototype, "getStatus").mockImplementation(coordinator.getStatus.bind(coordinator));
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("Discord presence 服务与 Pi 适配", () => {
	it("禁用时保留档位，启用校验配置，重载移除的档位后使用默认值", async () => {
		const service = new DiscordPresenceService();
		const context = { project: "o-pi", configProject: "/workspace/o-pi", model: undefined, sessionName: undefined, idle: true };
		expect(service.status()).toEqual({ enabled: false, profile: undefined, connection: "disabled" });
		expect(service.profileNames()).toEqual([]);

		const disabled = enabledConfig();
		disabled.enabled = false;
		disabled.application_id = "";
		vi.mocked(configModule.loadDiscordPresenceConfig).mockResolvedValue(disabled);
		await service.startSession(context);
		service.selectProfile("minimal");
		expect(service.status()).toEqual({ enabled: false, profile: "minimal", connection: "disabled" });
		await expect(service.enable(context)).rejects.toThrow("application_id");
		expect(coordinator.activations).toEqual([]);

		const reloaded = enabledConfig();
		delete reloaded.profiles.minimal;
		vi.mocked(configModule.loadDiscordPresenceConfig).mockResolvedValue(reloaded);
		await service.reload(context);
		expect(service.status()).toEqual({ enabled: true, profile: "detailed", connection: "connected" });
		await service.shutdown();
		expect(service.status()).toEqual({ enabled: false, profile: undefined, connection: "disabled" });
	});

	it("初始化错误交给 Pi 扩展边界处理", async () => {
		const handlers = new Map<string, (event: Record<string, unknown>, ctx: ContextStub) => Promise<void> | void>();
		const pi = {
			on(name: string, handler: (event: Record<string, unknown>, ctx: ContextStub) => Promise<void> | void) {
				handlers.set(name, handler);
			},
			registerCommand() {},
		} as unknown as ExtensionAPI;
		vi.mocked(configModule.loadDiscordPresenceConfig).mockRejectedValue(new Error("invalid presence config"));
		discordPresenceExtension(pi, hostSite);
		const start = handlers.get("session_start");
		if (start === undefined) throw new Error("session_start handler missing");

		await expect(start({ type: "session_start" }, {
			cwd: "/workspace/o-pi",
			mode: "tui",
			hasUI: true,
			model: undefined,
			isIdle: () => true,
			sessionManager: { getSessionName: () => undefined },
			ui: { notify: () => undefined },
		})).rejects.toThrow();
	});

	it.skipIf(process.platform === "win32")("本地协调端点准备失败时回滚为关闭状态", async () => {
		const blockedDirectory = path.join(temp.path, "blocked-endpoint");
		await writeFile(blockedDirectory, "not a directory");
		vi.mocked(DiscordPresenceCoordinatorClient.prototype.activate).mockRestore();
		vi.mocked(DiscordPresenceCoordinatorClient.prototype.deactivate).mockRestore();
		vi.mocked(DiscordPresenceCoordinatorClient.prototype.getStatus).mockRestore();
		vi.spyOn(endpointModule, "defaultCoordinatorEndpoint").mockReturnValue(path.join(blockedDirectory, "coordinator.sock"));
		const service = new DiscordPresenceService();
		await expect(service.startSession({
			project: "o-pi", configProject: "/workspace/o-pi", model: undefined, sessionName: undefined, idle: true,
		})).rejects.toThrow();
		expect(service.status()).toMatchObject({ enabled: false, connection: "disabled" });
	});

	it("reload 与 off/on 始终沿用 Pi 进程计时起点", async () => {
		const processStartedAt = Math.floor(performance.timeOrigin);
		const service = new DiscordPresenceService();
		const context = {
			project: "o-pi", configProject: "/workspace/o-pi", model: { id: "gpt", name: "GPT" }, sessionName: "Session", idle: true,
		};
		await service.startSession(context);
		vi.setSystemTime(new Date("2026-08-21T11:00:00Z"));
		await service.reload(context);
		expect(coordinator.activations).toHaveLength(2);
		expect(coordinator.activations[1]).toMatchObject({
			joinedAt: processStartedAt,
			activity: { details: "Waiting in o-pi", startTimestamp: processStartedAt },
		});
		expect(coordinator.deactivateCount).toBe(0);

		await service.disable();
		expect(coordinator.deactivateCount).toBe(1);
		vi.setSystemTime(new Date("2026-08-21T12:00:00Z"));
		await service.enable(context);
		expect(coordinator.activations[2]).toMatchObject({
			joinedAt: processStartedAt,
			activity: { startTimestamp: processStartedAt },
		});
	});

	it.each(["new", "resume", "fork", "reload"] as const)(
		"扩展运行时因 %s 重建后仍沿用当前 Pi 进程的计时起点",
		async (reason) => {
			const context = {
				cwd: "/workspace/o-pi",
				mode: "tui",
				hasUI: true,
				model: { id: "gpt", name: "GPT" },
				isIdle: () => true,
				sessionManager: { getSessionName: () => "Session" },
				ui: { notify: () => undefined },
			} as ContextStub;
			const registerRuntime = () => {
				const handlers = new Map<string, (event: Record<string, unknown>, ctx: ContextStub) => Promise<void> | void>();
				const pi = {
					on(name: string, handler: (event: Record<string, unknown>, ctx: ContextStub) => Promise<void> | void) {
						handlers.set(name, handler);
					},
					registerCommand() {},
				} as unknown as ExtensionAPI;
				discordPresenceExtension(pi, hostSite);
				return handlers;
			};

			const firstRuntime = registerRuntime();
			await firstRuntime.get("session_start")?.({ type: "session_start", reason: "startup" }, context);
			const processStartedAt = coordinator.activations[0]?.joinedAt;
			expect(processStartedAt).toBeTypeOf("number");
			await firstRuntime.get("session_shutdown")?.({ type: "session_shutdown", reason }, context);

			vi.setSystemTime(new Date("2026-08-21T11:00:00Z"));
			const replacementRuntime = registerRuntime();
			await replacementRuntime.get("session_start")?.({ type: "session_start", reason }, context);
			expect(coordinator.activations[1]).toMatchObject({
				joinedAt: processStartedAt,
				activity: { startTimestamp: processStartedAt },
			});
			await replacementRuntime.get("session_shutdown")?.({ type: "session_shutdown", reason: "quit" }, context);
		},
	);

	it("合并快速事件、切换 profile，并在 settled 与 shutdown 时更新和清理", async () => {
		const service = new DiscordPresenceService();
		await service.startSession({
			project: "o-pi", configProject: "/workspace/o-pi",
			model: { id: "gpt", name: "GPT" },
			sessionName: "Rich Presence",
			idle: true,
		});
		expect(coordinator.activities).toHaveLength(1);
		expect(coordinator.activities[0]).toMatchObject({ details: "Waiting in o-pi" });

		service.onTurnStart();
		service.onToolStart("read", "read", { path: "/secret/file.ts" });
		service.onToolStart("bash", "bash", { command: "git status --private" });
		service.onToolEnd("bash");
		service.onModelSelect({ id: "new", name: "New Model" });
		service.onSessionName("Renamed");
		expect(coordinator.activities.at(-1)).toMatchObject({ details: "Reading file.ts", state: "o-pi · New Model" });

		const sentBeforeMinimal = coordinator.activities.length;
		service.selectProfile("minimal");
		service.onToolStart("bash-minimal", "bash", { command: "npm test" });
		service.onToolEnd("bash-minimal");
		expect(coordinator.activities).toHaveLength(sentBeforeMinimal);
		service.onAgentSettled();
		expect(coordinator.activities.at(-1)).toMatchObject({ details: "Waiting for input", state: "Pi Coding Agent" });
		expect(coordinator.activities.at(-1)).not.toHaveProperty("startTimestamp");
		expect(service.status()).toMatchObject({ enabled: true, profile: "minimal", connection: "connected" });

		await service.shutdown();
		expect(coordinator.deactivateCount).toBe(1);
	});

	it("reload 保留流式工具记录和已稳定元数据", async () => {
		const service = new DiscordPresenceService();
		const context = { project: "o-pi", configProject: "/workspace/o-pi", model: undefined, sessionName: undefined, idle: false };
		await service.startSession(context);
		const stream = { messageKey: "message", contentIndex: 0, call: { id: "write", name: "write", arguments: {} } };
		service.onToolStream({ ...stream, phase: "start" });
		service.onToolStream({ ...stream, phase: "delta", delta: '{"path":"src/a' });
		await service.reload(context);
		service.onToolStream({ ...stream, phase: "delta", delta: '.ts"' });
		expect(coordinator.activities.at(-1)?.details).toBe("Writing a.ts");
		await service.disable();
		await service.enable(context);
		service.onToolStart("write", "write", { path: "wrong.py" });
		expect(coordinator.activities.at(-1)?.details).toBe("Writing a.ts");
		await service.shutdown();
	});

	it.each(["tui", "rpc"] as const)("%s 交互会话共用 Presence 活动、命令和清理", async (mode) => {
		const handlers = new Map<string, (event: Record<string, unknown>, ctx: ContextStub) => Promise<void> | void>();
		let command: Parameters<ExtensionAPI["registerCommand"]>[1] | undefined;
		const notices: Array<{ message: string; type: string | undefined }> = [];
		const extensionConfig = enabledConfig();
		extensionConfig.profiles["focus"] = {
			details: { thinking: "Focused" },
			state: "{project}",
			show_elapsed: true,
		};
		const pi = {
			on(name: string, handler: (event: Record<string, unknown>, ctx: ContextStub) => Promise<void> | void) {
				handlers.set(name, handler);
			},
			registerCommand(_name: string, options: Parameters<ExtensionAPI["registerCommand"]>[1]) {
				command = options;
			},
		} as unknown as ExtensionAPI;
		vi.mocked(configModule.loadDiscordPresenceConfig).mockResolvedValue(extensionConfig);
		discordPresenceExtension(pi, hostSite);
		const ctx = {
			cwd: "/workspace/o-pi",
			mode,
			hasUI: true,
			model: { id: "gpt", name: "GPT" },
			isIdle: () => true,
			sessionManager: { getSessionName: () => "Session" },
			ui: { notify: (message: string, type?: string) => notices.push({ message, type }) },
		} as ContextStub;

		await handlers.get("session_start")?.({ type: "session_start" }, ctx);
		handlers.get("turn_start")?.({ type: "turn_start" }, ctx);
		const streamedCall = { type: "toolCall", id: "edit-1", name: "edit", arguments: {} };
		const assistantMessage = { role: "assistant", timestamp: 1, content: [streamedCall] };
		handlers.get("message_update")?.({
			type: "message_update",
			message: assistantMessage,
			assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, partial: assistantMessage },
		}, ctx);
		expect(coordinator.activities.at(-1)).toMatchObject({ details: "Editing" });

		const completedCall = { ...streamedCall, arguments: { path: "/private/a.ts" } };
		const updatedMessage = { ...assistantMessage, content: [completedCall] };
		handlers.get("message_update")?.({
			type: "message_update",
			message: updatedMessage,
			assistantMessageEvent: {
				type: "toolcall_delta",
				contentIndex: 0,
				delta: '{"path":"/private/a.ts"',
				partial: updatedMessage,
			},
		}, ctx);
		expect(coordinator.activities.at(-1)).toMatchObject({ details: "Editing a.ts" });

		handlers.get("tool_execution_start")?.({
			type: "tool_execution_start", toolCallId: "edit-1", toolName: "edit", args: { path: "/other/b.ts" },
		}, ctx);
		expect(coordinator.activities.at(-1)).toMatchObject({ details: "Editing a.ts" });
		handlers.get("tool_execution_end")?.({ type: "tool_execution_end", toolCallId: "edit-1" }, ctx);
		handlers.get("model_select")?.({ type: "model_select", model: { id: "new", name: "New" } }, ctx);
		handlers.get("session_info_changed")?.({ type: "session_info_changed", name: "Renamed" }, ctx);
		handlers.get("agent_settled")?.({ type: "agent_settled" }, ctx);
		expect(command?.getArgumentCompletions?.("profile d")).toEqual([{ label: "profile detailed", value: "profile detailed" }]);
		expect(command?.getArgumentCompletions?.("profile f")).toEqual([{ label: "profile focus", value: "profile focus" }]);
		expect(command?.getArgumentCompletions?.("unknown")).toBeNull();
		await expect(command?.handler("profile missing", ctx as never)).rejects.toThrow();
		await command?.handler("profile focus", ctx as never);
		await command?.handler("status", ctx as never);
		await command?.handler("off", ctx as never);
		await command?.handler("on", ctx as never);
		await command?.handler("reload", ctx as never);
		await command?.handler("invalid", ctx as never);
		expect(notices.at(-1)).toMatchObject({ type: "error" });
		await handlers.get("session_shutdown")?.({ type: "session_shutdown" }, ctx);

		const activationCount = coordinator.activations.length;
		for (const mode of ["print", "json"] as const) {
			const headless = { ...ctx, mode, hasUI: false };
			await handlers.get("session_start")?.({ type: "session_start" }, headless);
			await command?.handler("on", headless as never);
			expect(notices.at(-1)).toEqual({ message: "/presence requires an interactive UI", type: "error" });
			expect(coordinator.activations).toHaveLength(activationCount);
		}
	});
});


interface ContextStub {
	cwd: string;
	mode: "tui" | "rpc" | "json" | "print";
	hasUI: boolean;
	model: { id: string; name: string } | undefined;
	isIdle(): boolean;
	sessionManager: { getSessionName(): string | undefined };
	ui: { notify(message: string, type?: string): void };
}
