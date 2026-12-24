import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ChildEvent, ChildTranscriptEvent, ObservedChildEvent } from "./protocol.ts";
import { subagentResponseModel, type SubagentResponseModel } from "../profiles/model.ts";

export class ChildProgress {
	private readonly committed = { input: 0, output: 0 };
	responseModel: SubagentResponseModel | undefined;
	private turn: { message: AssistantMessage; textIndex?: number } | undefined;
	private output = "";
	private stopReason: string | undefined;
	private error: string | undefined;

	consume(event: ChildEvent): { event: ObservedChildEvent; updated: boolean } {
		if (event.type !== "message_update") return { event, updated: this.accept(event) };
		const turn = this.turn;
		if (!turn) throw new Error("assistant update before message_start");
		const part = event.assistantMessageEvent;
		if (part.type === "text_start") { turn.textIndex = part.contentIndex; this.output = ""; }
		if (part.type === "text_end" || part.type === "text_delta") {
			if (turn.textIndex !== part.contentIndex) throw new Error(`${part.type} before text_start`);
			this.output = part.type === "text_delta" ? this.output + part.delta : part.content;
		}
		turn.message.usage = event.usage;
		return { event: { ...event, message: turn.message }, updated: part.type !== "text_start" };
	}

	private accept(event: ChildTranscriptEvent): boolean {
		switch (event.type) {
			case "message_start":
				if (this.turn) throw new Error("nested assistant message_start");
				this.responseModel = subagentResponseModel(event.message, this.responseModel);
				this.turn = { message: event.message };
				return false;
			case "message_end": {
				const message = event.message;
				if (message.role !== "assistant") return false;
				if (!this.turn) throw new Error("assistant end before message_start");
				this.responseModel = subagentResponseModel(message, this.responseModel);
				this.turn = undefined;
				this.output = message.content.findLast(part => part.type === "text")?.text ?? "";
				this.stopReason = message.stopReason;
				this.error = message.errorMessage;
				this.committed.input += message.usage.input;
				this.committed.output += message.usage.output;
				return true;
			}
			case "tool_execution_start":
			case "tool_execution_end": return true;
			default: return false;
		}
	}

	snapshot() {
		return {
			...this.responseModel, output: this.output,
			usage: {
				input: this.committed.input + (this.turn?.message.usage.input ?? 0),
				output: this.committed.output + (this.turn?.message.usage.output ?? 0),
			},
			...(this.turn && { protocolError: "Subagent protocol error: incomplete response" }),
		};
	}

	summary() {
		return {
			...this.snapshot(),
			...(this.stopReason !== undefined && { stopReason: this.stopReason }),
			...(this.error !== undefined && { error: this.error }),
		};
	}
}
