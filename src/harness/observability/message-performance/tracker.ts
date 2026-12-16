import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-ai";
import { countTextTokensSync } from "../../context/token-counter.ts";
import type { MeasuredAssistantMessage } from "./types.ts";

interface TextMeasurement {
	firstText: string;
	text: string;
	firstAt: number;
	lastAt: number;
}

/** 按正文块记录到达时间，只在正文结束时分词。 */
export class AssistantPerformanceTracker {
	private texts = new Map<number, TextMeasurement>();
	private bodyTps: Record<number, number | null> = {};

	updateMessage(message: MeasuredAssistantMessage, event: AssistantMessageEvent) {
		if (event.type === "text_delta" && event.delta.length > 0) {
			const at = performance.now();
			const text = this.texts.get(event.contentIndex);
			if (text) {
				text.text += event.delta;
				text.lastAt = at;
			} else {
				this.texts.set(event.contentIndex, { firstText: event.delta, text: event.delta, firstAt: at, lastAt: at });
			}
		} else if (event.type === "text_end") {
			this.bodyTps[event.contentIndex] = textTps(this.texts.get(event.contentIndex), event.content, message);
			this.texts.delete(event.contentIndex);
			const partial: MeasuredAssistantMessage = event.partial;
			message.opiPerformance = partial.opiPerformance = { bodyTps: { ...this.bodyTps } };
		}
	}

	endMessage(message: MeasuredAssistantMessage) {
		message.opiPerformance = { bodyTps: this.bodyTps };
		this.texts.clear();
		this.bodyTps = {};
	}
}

function textTps(text: TextMeasurement | undefined, content: string, message: AssistantMessage): number | null {
	// 单片段、缓冲后一次性返回或结束时改写正文，都无法推算生成区间。
	if (!text || text.lastAt <= text.firstAt || text.text !== content) return null;
	const scope = { modelId: message.model };
	const tokens = countTextTokensSync(content, scope).tokens - countTextTokensSync(text.firstText, scope).tokens;
	return tokens > 0 ? tokens * 1_000 / (text.lastAt - text.firstAt) : null;
}
