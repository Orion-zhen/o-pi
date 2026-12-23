import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { payloadKey } from "../../protocol/output-reference.ts";
import { type MessageContent, type MessageImage, type ChatMessage, type ToolOutputView, type ToolResultView, type ToolOutput } from "../../protocol/messages.ts";
import { projectToolOutput } from "./tool-output.ts";
import { SKILL_CONTEXT_MESSAGE } from "../../harness/context/skills/types.ts";
import { skillView } from "../../protocol/tool-details.ts";
import { isRecord } from "../../harness/platform/record.ts";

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
export class AttachmentStore {
	constructor(private images = new Map<string, string>(), private outputs = new Map<string, ToolResultView>()) {}

	/** 各进程的工具调用 ID 独立，延迟读取的载荷归同一会话。 */
	child(): AttachmentStore { return new AttachmentStore(this.images, this.outputs); }
	private progressSlots = new Map<string, ProgressSlot>();
	private pendingResults = new Map<string, ToolOutputView>();

	image(id: string): string {
		const data = this.images.get(id);
		if (data === undefined) throw new Error("图片已失效，请重新打开会话。");
		return data;
	}
	toolOutput(id: string): ToolResultView {
		const output = this.outputs.get(payloadKey(id));
		if (!output) throw new Error("工具结果已失效，请重新打开会话。");
		return output;
	}
	private imageReference(image: ImageContent): MessageImage {
		const imageId = crypto.randomUUID();
		this.images.set(imageId, image.data);
		return { type: "image", mimeType: image.mimeType, imageId };
	}
	private content(content: string | (TextContent | ImageContent)[]): MessageContent {
		return typeof content === "string" ? content : content.map((block) => block.type === "image" ? this.imageReference(block) : block);
	}
	/** 进度只保留最新载荷。版本变化触发重读，旧引用仍可用于在途请求。 */
	progress(toolCallId: string, name: string, output: ToolOutput, isError = false): ToolOutputView {
		let slot = this.progressSlots.get(toolCallId);
		if (!slot) {
			slot = { id: crypto.randomUUID(), version: 0, images: [] };
			this.progressSlots.set(toolCallId, slot);
		}
		slot.version++;
		return this.output(name, output, isError, slot);
	}
	/** 脱离临时进度表，载荷由结果消息接管或随调用释放。 */
	detachProgress(toolCallId: string): ProgressSlot | undefined {
		const slot = this.progressSlots.get(toolCallId);
		this.progressSlots.delete(toolCallId);
		return slot;
	}
	releaseProgress(toolCallId: string): void {
		const slot = this.detachProgress(toolCallId);
		if (!slot) return;
		this.outputs.delete(slot.id);
		for (const id of slot.images) this.images.delete(id);
	}
	private complete(toolCallId: string, name: string, output: ToolOutput, isError: boolean): ToolOutputView {
		const slot = this.detachProgress(toolCallId);
		if (slot) slot.version++;
		return this.output(name, output, isError, slot);
	}
	/** 顶层结果供实时消息和历史共用，历史接管后释放暂存。 */
	retainResult(toolCallId: string, name: string, output: ToolOutput, isError: boolean): ToolOutputView {
		const value = this.complete(toolCallId, name, output, isError);
		this.pendingResults.set(toolCallId, value);
		return value;
	}
	releaseResult(toolCallId: string): void {
		this.pendingResults.delete(toolCallId);
	}
	output(name: string, output: ToolOutput, isError = false, slot?: ProgressSlot): ToolOutputView {
		// 工具结果的 content 是扩展边界，只识别顶层的标准图片块。
		const content: unknown = Array.isArray(output.content) ? output.content.map((block: unknown) => {
			if (!isRecord(block) || block.type !== "image" || typeof block.data !== "string" || typeof block.mimeType !== "string") return block;
			const image = this.imageReference({ type: "image", data: block.data, mimeType: block.mimeType });
			slot?.images.push(image.imageId);
			return image;
		}) : output.content;
		const value = projectToolOutput(name, { content, details: output.details }, isError);
		if (fitsInline(value)) {
			if (slot && this.outputs.has(slot.id)) this.outputs.set(slot.id, value);
			return { preview: value };
		}
		const key = slot?.id ?? crypto.randomUUID();
		value.error = value.error.slice(0, 240);
		this.outputs.set(key, value);
		const id = slot ? `${key}/${slot.version}` : key;
		if (value.view === "subagent") {
			const d = value.details;
			return { fullId: id, preview: { ...value, details: { ...d, agent: d.agent.slice(0, 240), task: d.task.slice(0, 320),
				model: d.model?.slice(0, 240), thinkingLevel: d.thinkingLevel?.slice(0, 240),
				error: value.error, warnings: [] } } };
		}
		return {
			fullId: id,
			preview: {
				facts: value.facts, interruption: value.interruption, error: value.error, content: [],
				...(value.view === "skill" ? { view: "skill", details: value.details } : { view: "raw" }),
			},
		};
	}
	message(message: AgentMessage): ChatMessage {
		switch (message.role) {
			case "user": {
				const { timestamp } = message;
				return { ...message, content: this.content(message.content),
					timestamp: typeof timestamp === "number" && Number.isFinite(new Date(timestamp).getTime()) ? timestamp : null };
			}
			case "custom": {
				if (message.customType === SKILL_CONTEXT_MESSAGE) {
					const skill = skillView(message.content, message.details);
					if (skill) return { ...message, ...skill };
				}
				return { ...message, content: this.content(message.content), view: "raw" };
			}
			case "toolResult": {
				const { content, details, ...fields } = message;
				return { ...fields, output: this.pendingResults.get(message.toolCallId)
					?? this.complete(message.toolCallId, message.toolName, { content, details }, message.isError) };
			}
			default: return message;
		}
	}
}
