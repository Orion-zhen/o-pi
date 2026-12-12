import { randomUUID } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { payloadKey } from "../../shared/messages/output.ts";
import { type GuiContent, type GuiImage, type GuiMessage, type GuiToolOutput, type GuiToolResult, type ToolOutput } from "../../shared/messages/types.ts";
import { projectToolOutput } from "../../shared/messages/tool-output.ts";
import { isSkillLoadDetails, SKILL_CONTEXT_MESSAGE } from "../../../harness/context/skills/types.ts";

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

const INLINE_LIMIT = 64_000;
const oversized = Symbol("oversized");
interface ProgressSlot { id: string; version: number; images: string[] }

/** 按 JSON 长度下界提前停止，避免为大小判断复制整份大正文。小结果仍按实际编码长度判断。 */
function fitsInline(value: ToolOutput): boolean {
	let remaining = INLINE_LIMIT;
	try {
		return JSON.stringify(value, function (this: unknown, key: string, item: unknown) {
			if (typeof item === "string") remaining -= item.length + 2;
			else if (typeof item === "number") remaining -= Number.isFinite(item) ? String(item).length : 4;
			else if (typeof item === "boolean") remaining -= item ? 4 : 5;
			else if (typeof item === "object") remaining -= item === null ? 4 : 2;
			else return item;
			if (key && !Array.isArray(this)) remaining -= key.length + 3;
			if (remaining < 0) throw oversized;
			return item;
		}).length <= INLINE_LIMIT;
	} catch (error) {
		if (error === oversized) return false;
		throw error;
	}
}

/** 只投影协议定义的正文和图片，不递归改写扩展 details 或工具参数。 */
export class GuiPayloads {
	constructor(private images = new Map<string, string>(), private outputs = new Map<string, GuiToolResult>()) {}

	/** 各进程的工具调用 ID 独立，延迟读取的载荷归同一 GUI 会话。 */
	child(): GuiPayloads { return new GuiPayloads(this.images, this.outputs); }
	private progressSlots = new Map<string, ProgressSlot>();
	private pendingResults = new Map<string, GuiToolOutput>();

	image(id: string): string {
		const data = this.images.get(payloadKey(id));
		if (data === undefined) throw new Error("图片已失效，请重新打开会话。");
		return data;
	}
	toolOutput(id: string): GuiToolResult {
		const output = this.outputs.get(payloadKey(id));
		if (!output) throw new Error("工具结果已失效，请重新打开会话。");
		return output;
	}
	private imageReference(image: ImageContent, slot?: { id: string; version: number }): GuiImage {
		const id = slot?.id ?? randomUUID();
		this.images.set(id, image.data);
		return { type: "image", mimeType: image.mimeType, imageId: slot ? `${id}/${slot.version}` : id };
	}
	private content(content: string | (TextContent | ImageContent)[]): GuiContent {
		return typeof content === "string" ? content : content.map((block) => block.type === "image" ? this.imageReference(block) : block);
	}
	/** 进度只保留最新载荷。版本变化触发重读，旧引用仍可用于在途请求。 */
	progress(toolCallId: string, name: string, output: ToolOutput): GuiToolOutput {
		let slot = this.progressSlots.get(toolCallId);
		if (!slot) {
			slot = { id: randomUUID(), version: 0, images: [] };
			this.progressSlots.set(toolCallId, slot);
		}
		slot.version++;
		return this.output(name, output, slot);
	}
	complete(toolCallId: string, name: string, output: ToolOutput): GuiToolOutput {
		const slot = this.progressSlots.get(toolCallId);
		if (slot) slot.version++;
		const value = this.output(name, output, slot);
		this.progressSlots.delete(toolCallId);
		return value;
	}
	/** 顶层结果供实时消息和历史共用，历史接管后释放暂存。 */
	retainResult(toolCallId: string, name: string, output: ToolOutput): GuiToolOutput {
		const value = this.complete(toolCallId, name, output);
		this.pendingResults.set(toolCallId, value);
		return value;
	}
	releaseResult(toolCallId: string): void {
		this.pendingResults.delete(toolCallId);
	}
	output(name: string, output: ToolOutput, slot?: ProgressSlot): GuiToolOutput {
		// 工具结果的 content 是扩展边界，只识别顶层的标准图片块。
		let imageIndex = 0;
		const content: unknown = Array.isArray(output.content) ? output.content.map((block: unknown) => {
			if (!record(block) || block.type !== "image" || typeof block.data !== "string" || typeof block.mimeType !== "string") return block;
			return this.imageReference({ type: "image", data: block.data, mimeType: block.mimeType },
				slot ? { id: slot.images[imageIndex++] ??= randomUUID(), version: slot.version } : undefined);
		}) : output.content;
		const raw = { content, details: output.details };
		const value = projectToolOutput(name, raw);
		const inline = fitsInline(value.view === "subagent" ? value : raw);
		if (slot && (this.outputs.has(slot.id) || !inline)) this.outputs.set(slot.id, value);
		if (inline) return { preview: value };
		const id = slot ? `${slot.id}/${slot.version}` : randomUUID();
		if (!slot) this.outputs.set(id, value);
		if (value.view === "subagent") {
			const d = value.details;
			return { fullId: id, preview: { ...value, details: { ...d, agent: d.agent.slice(0, 240), task: d.task.slice(0, 320),
				model: d.model?.slice(0, 240), thinkingLevel: d.thinkingLevel?.slice(0, 240),
				error: value.error, warnings: [] } } };
		}
		const details = record(output.details) ? output.details : {};
		const first = Array.isArray(content) ? content.find((block: unknown) => record(block) && block.type === "text") : undefined;
		return {
			fullId: id,
			preview: {
				facts: value.facts, aborted: value.aborted,
				error: record(details.error) ? value.error : value.error.slice(0, 240),
				content: record(first) && typeof first.text === "string" ? [{ type: "text", text: first.text.slice(0, 240) }] : [],
				...(value.view === "skill" ? { view: "skill", details: value.details } : { view: "raw", details: { status: details.status, error: details.error } }),
			},
		};
	}
	message(message: AgentMessage): GuiMessage {
		switch (message.role) {
			case "user": {
				const { timestamp } = message;
				return { ...message, content: this.content(message.content),
					timestamp: typeof timestamp === "number" && Number.isFinite(new Date(timestamp).getTime()) ? timestamp : null };
			}
			case "custom": {
				const content = this.content(message.content);
				return message.customType === SKILL_CONTEXT_MESSAGE && isSkillLoadDetails(message.details)
					? { ...message, content, view: "skill", details: message.details }
					: { ...message, content, view: "raw" };
			}
			case "toolResult": {
				const { content, details, ...fields } = message;
				return { ...fields, output: this.pendingResults.get(message.toolCallId)
					?? this.complete(message.toolCallId, message.toolName, { content, details }) };
			}
			default: return message;
		}
	}
}
