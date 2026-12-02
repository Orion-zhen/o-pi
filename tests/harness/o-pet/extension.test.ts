import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createEventBus, type ExtensionEvent, type MessageUpdateEvent } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { APPROVAL_STATUS_CHANNEL } from "../../../src/harness/approval/events.ts";
import oPetExtension from "../../../src/harness/extensions/o-pet.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { preserveEnv } from "../../helpers/lifecycle.ts";
import { listenForPet, usePetEndpoint } from "./fixtures.ts";

usePetEndpoint();
preserveEnv("USERNAME", "XDG_RUNTIME_DIR");
afterEach(() => vi.useRealTimers());

const assistant: AssistantMessage = {
	role: "assistant", content: [], api: "openai-responses", provider: "openai", model: "test", stopReason: "stop", timestamp: 0,
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
};

async function openSession() {
	const { messages } = await listenForPet();
	const events = createEventBus();
	const { handlers } = registerExtension(oPetExtension, { events });
	const ctx = { sessionManager: { getSessionId: () => "session-from-pi" } };
	const emit = (event: ExtensionEvent) => handlers.get(event.type)?.(event, ctx);
	const close = () => { emit({ type: "session_shutdown", reason: "quit" }); };
	onTestFinished(close);
	emit({ type: "session_start", reason: "startup" });
	await vi.waitFor(() => expect(messages).toEqual([{ type: "hello", clientId: expect.any(String), sessionId: "session-from-pi" }]));
	async function finish() {
		close();
		await vi.waitFor(() => expect(messages.at(-1)).toEqual({ type: "goodbye" }));
		return messages.slice(1, -1);
	}
	return { emit, events, finish };
}

it.runIf(process.platform === "win32" || process.platform === "linux")("缺少默认端点配置时，会话启动但不绑定桌宠", () => {
	delete process.env.O_PET_ENDPOINT;
	delete process.env[process.platform === "win32" ? "USERNAME" : "XDG_RUNTIME_DIR"];
	const { handlers } = registerExtension(oPetExtension);
	handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, { sessionManager: { getSessionId: () => "session" } });
	expect(handlers.has("agent_start")).toBe(false);
});

it("桌宠依次收到工具调用、审批、执行进度和下一轮回复", async () => {
	const { emit, events, finish } = await openSession();
	vi.useFakeTimers({ toFake: ["Date"], now: 0 });
	const update = (event: Extract<MessageUpdateEvent["assistantMessageEvent"], { contentIndex: number }>) =>
		emit({ type: "message_update", message: event.partial, assistantMessageEvent: event });
	const toolName = "bash", toolCallId = "build-1", args = { command: "bun run build:tui" };
	const tool = { toolName, toolCallId, args };
	const thinking = { type: "thinking", thinking: "" } as const;
	const call = { type: "toolCall", name: toolName, id: toolCallId, arguments: args } as const;
	const request: AssistantMessage = { ...assistant, content: [thinking, call], stopReason: "toolUse" };
	emit({ type: "agent_start" });
	emit({ type: "turn_start", turnIndex: 0, timestamp: 0 });
	update({ type: "thinking_start", contentIndex: 0, partial: { ...assistant, content: [thinking] } });
	update({ type: "toolcall_start", contentIndex: 1, partial: { ...assistant, content: [thinking, { ...call, arguments: {} }] } });
	update({ type: "toolcall_end", contentIndex: 1, partial: request, toolCall: call });
	emit({ type: "message_end", message: request });
	emit({ type: "tool_execution_start", ...tool });
	events.emit(APPROVAL_STATUS_CHANNEL, { type: "requested", toolCallId, toolName });
	events.emit(APPROVAL_STATUS_CHANNEL, { type: "resolved", toolCallId, outcome: "approved" });
	for (const elapsed of [100, 300, 2_000]) {
		vi.setSystemTime(elapsed);
		emit({ type: "tool_execution_update", ...tool, partialResult: { content: [{ type: "text", text: "Building…" }] } });
	}
	emit({ type: "tool_execution_end", ...tool, result: { content: [{ type: "text", text: "Build complete" }] }, isError: false });
	emit({ type: "turn_start", turnIndex: 1, timestamp: Date.now() });
	const reply: AssistantMessage = { ...assistant, timestamp: Date.now(), content: [{ type: "text", text: "" }] };
	update({ type: "text_start", contentIndex: 0, partial: reply });
	emit({ type: "message_end", message: { ...reply, content: [{ type: "text", text: "构建成功。" }] } });
	emit({ type: "agent_settled", aborted: false });
	expect(await finish()).toEqual([
		{ type: "agent_started" }, { type: "turn_started" }, { type: "thinking_started" }, { type: "tool_observed", toolName },
		{ type: "tool_started", toolCallId, toolName }, { type: "approval_requested", toolCallId, toolName },
		{ type: "approval_resolved", toolCallId, outcome: "approved" }, { type: "tool_progressed", toolCallId },
		{ type: "tool_progressed", toolCallId }, { type: "tool_finished", toolCallId, outcome: "success" },
		{ type: "turn_started" }, { type: "reply_started" }, { type: "reply_finished" },
		{ type: "agent_settled", outcome: "success", durationMs: 2_000 },
	].map(event => ({ type: "event", event })));
});

it.each(["error", "aborted"] as const)("会话以 %s 结束时，桌宠收到对应状态而非回复完成", async stopReason => {
	const { emit, finish } = await openSession();
	emit({ type: "agent_start" });
	emit({ type: "turn_start", turnIndex: 0, timestamp: Date.now() });
	emit({ type: "message_end", message: { ...assistant, stopReason } });
	emit({ type: "agent_settled", aborted: stopReason === "aborted" });
	expect(await finish()).toEqual([
		{ type: "agent_started" }, { type: "turn_started" }, { type: "agent_settled", outcome: stopReason, durationMs: expect.any(Number) },
	].map(event => ({ type: "event", event })));
});

it("服务暂时不可用后重试成功，桌宠按最后一次运行结算", async () => {
	const { emit, finish } = await openSession();
	vi.useFakeTimers({ toFake: ["Date"], now: 0 });
	emit({ type: "agent_start" });
	emit({ type: "turn_start", turnIndex: 0, timestamp: 0 });
	emit({ type: "message_end", message: { ...assistant, stopReason: "error", errorMessage: "503 Service Unavailable" } });
	vi.setSystemTime(2_000);
	emit({ type: "agent_start" });
	emit({ type: "turn_start", turnIndex: 0, timestamp: Date.now() });
	vi.setSystemTime(2_250);
	emit({ type: "message_end", message: { ...assistant, timestamp: 2_000, content: [{ type: "text", text: "完成。" }] } });
	emit({ type: "agent_settled", aborted: false });
	expect((await finish()).at(-1)).toEqual({ type: "event", event: { type: "agent_settled", outcome: "success", durationMs: 250 } });
});
