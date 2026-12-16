import type { OpenAICompletionsCompat } from "@earendil-works/pi-ai";

type Encoding = { effort: false | "level" | "none" | "explicit"; toggle: boolean };
export interface ThinkingCapabilities {
	usesEffortControl: boolean;
	on: Encoding;
	off: Encoding;
}

const level: Encoding = { effort: "level", toggle: false };
const none: Encoding = { effort: "none", toggle: false };
const omitted: Encoding = { effort: false, toggle: false };
const toggle: Encoding = { effort: false, toggle: true };

/** SDK 未导出编码能力。只读取已合并的 compat，并用最终请求测试校验。 */
export function thinkingCapabilities(api: "openai-completions" | "openai-responses", providerId: string, compat: OpenAICompletionsCompat): ThinkingCapabilities {
	if (api === "openai-responses") return { usesEffortControl: false, on: level, off: providerId === "github-copilot" ? omitted : none };
	const supportsEffort = compat.supportsReasoningEffort === true;
	switch (compat.thinkingFormat ?? "openai") {
		case "openai":
			return { usesEffortControl: true, on: supportsEffort ? level : omitted, off: { effort: supportsEffort && "explicit", toggle: false } };
		case "openrouter":
		case "string-thinking":
			return { usesEffortControl: false, on: level, off: none };
		case "ant-ling":
		case "deepseek":
		case "together":
		case "zai":
		case "qwen":
			return { usesEffortControl: true, on: { effort: supportsEffort && "level", toggle: true }, off: toggle };
		case "qwen-chat-template":
			return { usesEffortControl: false, on: toggle, off: toggle };
		case "chat-template":
		case "baseten": {
			const baseten = compat.thinkingFormat === "baseten";
			const template = baseten ? compat.chatTemplateArgs : compat.chatTemplateKwargs;
			const variables = Object.values(template ?? {}).filter((value) => typeof value === "object" && value !== null);
			function encode(active: typeof variables, effort: "level" | "explicit"): Encoding {
				const sendsEffort = (baseten && supportsEffort) || active.some(({ $var }) => $var === "thinking.effort");
				return { effort: sendsEffort && effort, toggle: active.some(({ $var }) => $var === "thinking.enabled") };
			}
			return { usesEffortControl: baseten, on: encode(variables, "level"), off: encode(variables.filter((value) => !value.omitWhenOff), "explicit") };
		}
	}
}
