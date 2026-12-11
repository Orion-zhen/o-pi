import type { ExtensionAPI, MessageUpdateEvent, MessageEndEvent, ToolExecutionStartEvent, ToolExecutionUpdateEvent, ToolExecutionEndEvent, AgentSettledEvent } from "@earendil-works/pi-coding-agent";
import { APPROVAL_STATUS_CHANNEL, type ApprovalStatusEvent } from "../approval/events.ts";
import { OPetClient } from "../o-pet/client.ts";
import { resolveOPetEndpoint } from "../o-pet/endpoint.ts";

const TOOL_PROGRESS_INTERVAL_MS = 1_500;

export default function oPetExtension(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		const pet = openPet(ctx.sessionManager.getSessionId(), pi.events);
		if (!pet) return;
		const off = [
			pi.on("agent_start", pet.agent_start),
			pi.on("turn_start", pet.turn_start),
			pi.on("message_update", pet.message_update),
			pi.on("message_end", pet.message_end),
			pi.on("tool_execution_start", pet.tool_execution_start),
			pi.on("tool_execution_update", pet.tool_execution_update),
			pi.on("tool_execution_end", pet.tool_execution_end),
			pi.on("agent_settled", pet.agent_settled),
			pi.on("session_shutdown", () => { for (const remove of off) remove(); pet.close(); }),
		];
	});
}

export function openPet(sessionId: string, events: ExtensionAPI["events"]) {
	let endpoint: string;
	try { endpoint = resolveOPetEndpoint(); } catch { return; }
	const client = new OPetClient(sessionId, endpoint);
	let startedAt: number | undefined;
	let lastOutcome: "success" | "error" = "success";
	const progressAt = new Map<string, number>();
	const toolNames = new Map<string, string>();

	function onMessageUpdate({ assistantMessageEvent: update, message }: MessageUpdateEvent): void {
		switch (update.type) {
			case "thinking_start": return client.publish({ type: "thinking_started" });
			case "text_start": return client.publish({ type: "reply_started" });
			case "toolcall_start": case "toolcall_delta": case "toolcall_end": {
				const call = update.type === "toolcall_end" ? update.toolCall : update.partial.content[update.contentIndex];
				if (call?.type !== "toolCall") throw new Error("o-pet received an invalid tool stream event.");
				const key = `${message.timestamp}:${update.contentIndex}`;
				if (!call.name || toolNames.get(key) === call.name) return;
				toolNames.set(key, call.name);
				client.publish({ type: "tool_observed", toolName: call.name });
			}
		}
	}

	const remove = events.on(APPROVAL_STATUS_CHANNEL, data => {
		const event = data as ApprovalStatusEvent;
		if (event.type === "requested") client.publish({ type: "approval_requested", toolCallId: event.toolCallId, toolName: event.toolName });
		else client.publish({ type: "approval_resolved", toolCallId: event.toolCallId, outcome: event.outcome });
	});
	return {
		agent_start: () => {
			startedAt = Date.now();
			lastOutcome = "success";
			progressAt.clear();
			client.publish({ type: "agent_started" });
		},
		turn_start: () => client.publish({ type: "turn_started" }),
		message_update: onMessageUpdate,
		message_end: ({ message }: MessageEndEvent) => {
			if (message.role !== "assistant") return;
			lastOutcome = message.stopReason === "error" ? "error" : "success";
			if (message.stopReason === "stop" || message.stopReason === "length") client.publish({ type: "reply_finished" });
		},
		tool_execution_start: ({ toolCallId, toolName }: ToolExecutionStartEvent) => {
			progressAt.delete(toolCallId);
			client.publish({ type: "tool_started", toolCallId, toolName });
		},
		tool_execution_update: ({ toolCallId }: ToolExecutionUpdateEvent) => {
			const now = Date.now();
			const previous = progressAt.get(toolCallId);
			if (previous !== undefined && now - previous < TOOL_PROGRESS_INTERVAL_MS) return;
			progressAt.set(toolCallId, now);
			client.publish({ type: "tool_progressed", toolCallId });
		},
		tool_execution_end: ({ toolCallId, isError }: ToolExecutionEndEvent) => {
			progressAt.delete(toolCallId);
			client.publish({ type: "tool_finished", toolCallId, outcome: isError ? "error" : "success" });
		},
		agent_settled: ({ aborted }: AgentSettledEvent) => {
			const durationMs = startedAt === undefined ? 0 : Math.max(0, Date.now() - startedAt);
			client.publish({ type: "agent_settled", outcome: aborted ? "aborted" : lastOutcome, durationMs });
			startedAt = undefined;
			toolNames.clear();
			progressAt.clear();
		},
		close() { remove(); client.shutdown(); },
	};
}
