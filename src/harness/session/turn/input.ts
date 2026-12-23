import { contentText, type ImageContent, type UserMessage } from "@earendil-works/pi-ai";
import { executeSkillLoad, findSkill } from "../../context/skills/executor.ts";
import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from "../../models/auth/guidance.ts";
import { expandPromptTemplate, expandTemplate, type PromptTemplate } from "../../context/templates/template.ts";
import { processImage } from "../../platform/media/image/process.ts";
import type { PromptImage, PromptOptions } from "../options.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

export type ResolvedPrompt = string
	| { kind: "skill"; name: string; task: string }
	| { kind: "template"; template: PromptTemplate; args: string };
export type QueuedMessage = Readonly<{ id: number; text: string }>;
type QueuedPrompt = { preview: QueuedMessage; images: PromptImage[] };

export class SessionInput {
	constructor(private session: WorkspaceSession) {}

	// SDK 负责投递，界面需要显示两条队列的全部内容。相同文本也按消息对象区分。
	private readonly steer = new Map<UserMessage, QueuedPrompt>();
	private readonly followUp = new Map<UserMessage, QueuedPrompt>();
	private nextId = 0;

	get queue() {
		return {
			steering: Array.from(this.steer.values(), item => item.preview),
			followUp: Array.from(this.followUp.values(), item => item.preview),
		};
	}

	stagePrompt(text: string, { images = [], streamingBehavior: mode }: PromptOptions = {}) {
		const message: UserMessage = {
			role: "user", timestamp: Date.now(), content: [{ type: "text", text }, ...images],
		};
		if (!this.session.isStreaming) return message;
		if (!mode) throw new Error("Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.");
		this[mode].set(message, { preview: { id: this.nextId++, text }, images });
		this.session.agent[mode](message);
		this.session.emit({ type: "queue_update" });
	}

	async deliver(message: UserMessage) {
		if (this.steer.delete(message) || this.followUp.delete(message)) this.session.emit({ type: "queue_update" });
		// 首条消息和已出队的消息都按投递时的模型处理图片。
		if (typeof message.content === "string") return;
		const images = message.content.filter(block => block.type === "image");
		if (images.length) message.content = await this.promptContent(contentText(message.content, ""), images);
	}

	clearQueue() {
		const messages = [...this.steer.values(), ...this.followUp.values()];
		this.steer.clear();
		this.followUp.clear();
		this.session.agent.clearAllQueues();
		this.session.emit({ type: "queue_update" });
		return messages.map(({ preview, images }) => ({
			text: preview.text,
			images: images.map(({ data, mimeType }) => ({ data, mimeType })),
		}));
	}

	async preparePrompt(prompt: ResolvedPrompt): Promise<string | undefined> {
		if (typeof prompt === "string") return prompt;
		if (prompt.kind === "template") return expandTemplate(prompt.template, prompt.args);
		try {
			const candidate = findSkill(this.session.skills, prompt.name);
			const result = await executeSkillLoad(this.session, this.session.sessionManager, { loadedBy: "manual", candidate });
			this.session.appendSkillContext(result);
		} catch (error) {
			this.session.bindings.notify(error instanceof Error ? error.message : "skill loading failed.", "error");
			return;
		}
		if (prompt.task) return expandPromptTemplate(prompt.task, this.session.resources.prompts);
	}

	private async promptContent(text: string, images: ImageContent[]): Promise<UserMessage["content"]> {
		const resize = this.session.model?.inputLimits?.images?.resize;
		const normalizedImages: ImageContent[] = [];
		const hints: string[] = [];
		for (const image of images) {
			const processed = await processImage(Buffer.from(image.data, "base64"), image.mimeType, {
				autoResizeImages: this.session.settingsManager.session.value.images.auto_resize,
				...(resize && { resizeOptions: resize }),
			});
			if (!processed.ok) {
				hints.push(processed.message);
				continue;
			}
			normalizedImages.push({ type: "image", data: processed.data, mimeType: processed.mimeType });
			hints.push(...processed.hints);
		}
		if (hints.length) text += "\n\n" + hints.join("\n");
		return [{ type: "text", text }, ...normalizedImages];
	}

	async validateModelAndAuth(): Promise<void> {
		const { model, modelRuntime } = this.session;
		if (!model) throw new Error(formatNoModelSelectedMessage());
		const { provider } = model;
		if (modelRuntime.hasConfiguredAuth(provider) || await modelRuntime.checkAuth(provider)) return;
		throw new Error(formatNoApiKeyFoundMessage(provider));
	}
}
