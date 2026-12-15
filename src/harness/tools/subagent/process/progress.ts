import type { Usage } from "@earendil-works/pi-ai";
import type { ChildEvent } from "./protocol.ts";
import { subagentResponseModel, type SubagentResponseModel } from "../profiles/model.ts";

/** 父卡片只保留当前动作。完整工具参数和结果属于子会话。 */
export class ChildProgress {
	private readonly committed = { input: 0, output: 0 };
	private responseModel: SubagentResponseModel | undefined;
	private turn: { usage?: Usage; textIndex?: number } | undefined;
	private output = "";
	private stopReason: string | undefined;
	private error: string | undefined;
	private readonly tools = new Map<string, string>();

	consume(event: ChildEvent): boolean {
		switch (event.type) {
			case "message_start":
				if (event.message.role !== "assistant") return false;
				if (this.turn) throw new Error("nested assistant message_start");
				this.responseModel = subagentResponseModel(event.message, this.responseModel);
				this.turn = {};
				return false;
			case "message_update": {
				const turn = this.turn;
				if (!turn) throw new Error("assistant update before message_start");
				turn.usage = event.usage;
				const part = event.assistantMessageEvent;
				if (part.type === "toolcall_start") this.tools.set(part.id, part.toolName);
				if (part.type === "text_start") { turn.textIndex = part.contentIndex; this.output = ""; return false; }
				if (part.type === "text_end" || part.type === "text_delta") {
					if (turn.textIndex !== part.contentIndex) throw new Error(`${part.type} before text_start`);
					this.output = part.type === "text_delta" ? this.output + part.delta : part.content;
				}
				return true;
			}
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
			case "tool_execution_start": {
				const args: unknown = event.args;
				const target = args && typeof args === "object" && ["path", "query", "command", "url"].map(k => Reflect.get(args, k)).find(v => typeof v === "string");
				this.tools.set(event.toolCallId, typeof target === "string" ? `${event.toolName} ${target.slice(0, 120)}` : event.toolName);
				return true;
			}
			case "tool_execution_end": return this.tools.delete(event.toolCallId);
			default: return false;
		}
	}

	activity() {
		const currentTool = [...this.tools.values()].at(-1);
		return { ...this.responseModel, ...(currentTool && { currentTool }) };
	}

	snapshot() {
		return {
			...this.activity(), output: this.output,
			usage: {
				input: this.committed.input + (this.turn?.usage?.input ?? 0),
				output: this.committed.output + (this.turn?.usage?.output ?? 0),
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
