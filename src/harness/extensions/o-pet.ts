import type { ExtensionAPI, MessageUpdateEvent } from "@earendil-works/pi-coding-agent";
import { APPROVAL_STATUS_CHANNEL, type ApprovalStatusEvent } from "../approval/events.ts";
import { OPetClient } from "../o-pet/client.ts";
import { resolveOPetEndpoint } from "../o-pet/endpoint.ts";

const TOOL_PROGRESS_INTERVAL_MS = 1_500;

export default function oPetExtension(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		let endpoint: string;
		try {
			endpoint = resolveOPetEndpoint();
		} catch {
			return;
		}
		bindSession(pi, new OPetClient(ctx.sessionManager.getSessionId(), endpoint));
	});
}

function bindSession(pi: ExtensionAPI, client: OPetClient): void {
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

	const unsubscribe = [
		pi.on("agent_start", () => {
			startedAt = Date.now();
			lastOutcome = "success";
			progressAt.clear();
			client.publish({ type: "agent_started" });
		}),
		pi.on("turn_start", () => client.publish({ type: "turn_started" })),
		pi.on("message_update", onMessageUpdate),
		pi.on("message_end", ({ message }) => {
			if (message.role !== "assistant") return;
			lastOutcome = message.stopReason === "error" ? "error" : "success";
			if (message.stopReason === "stop" || message.stopReason === "length") client.publish({ type: "reply_finished" });
		}),
		pi.on("tool_execution_start", ({ toolCallId, toolName }) => {
			progressAt.delete(toolCallId);
			client.publish({ type: "tool_started", toolCallId, toolName });
		}),
		pi.on("tool_execution_update", ({ toolCallId }) => {
			const now = Date.now();
			const previous = progressAt.get(toolCallId);
			if (previous !== undefined && now - previous < TOOL_PROGRESS_INTERVAL_MS) return;
			progressAt.set(toolCallId, now);
			client.publish({ type: "tool_progressed", toolCallId });
		}),
		pi.on("tool_execution_end", ({ toolCallId, isError }) => {
			progressAt.delete(toolCallId);
			client.publish({ type: "tool_finished", toolCallId, outcome: isError ? "error" : "success" });
		}),
		pi.events.on(APPROVAL_STATUS_CHANNEL, data => {
			const event = data as ApprovalStatusEvent;
			if (event.type === "requested") client.publish({ type: "approval_requested", toolCallId: event.toolCallId, toolName: event.toolName });
			else client.publish({ type: "approval_resolved", toolCallId: event.toolCallId, outcome: event.outcome });
		}),
		pi.on("agent_settled", ({ aborted }) => {
			const durationMs = startedAt === undefined ? 0 : Math.max(0, Date.now() - startedAt);
			client.publish({ type: "agent_settled", outcome: aborted ? "aborted" : lastOutcome, durationMs });
			startedAt = undefined;
			toolNames.clear();
			progressAt.clear();
		}),
		pi.on("session_shutdown", () => {
			for (const off of unsubscribe) off();
			client.shutdown();
		}),
	];
}
