import { contentText, type ImageContent, type UserMessage } from "@earendil-works/pi-ai";
import { parseSkillInvocation } from "../../context/skills/commands.ts";
import { executeSkillLoad, findSkill } from "../../context/skills/executor.ts";
import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from "../../models/auth/guidance.ts";
import { expandPromptTemplate } from "../../context/templates/template.ts";
import { processImage } from "../../platform/media/image/process.ts";
import type { PromptOptions } from "../options.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

export class SessionInput {
	constructor(private session: WorkspaceSession) {}

	// SDK 负责投递，界面需要显示两条队列的全部内容。相同文本也按消息对象区分。
	private readonly queued = new Map<UserMessage, "steering" | "followUp">();

	get queue() {
		const snapshot: { steering: string[]; followUp: string[] } = { steering: [], followUp: [] };
		for (const [message, kind] of this.queued) snapshot[kind].push(contentText(message.content, ""));
		return snapshot;
	}

	queuePrompt(message: UserMessage, mode: PromptOptions["streamingBehavior"]) {
		if (!mode) throw new Error("Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.");
		this.queued.set(message, mode === "steer" ? "steering" : "followUp");
		this.session.agent[mode](message);
		this.session.emit({ type: "queue_update", ...this.queue });
	}

	async deliver(message: UserMessage) {
		if (this.queued.delete(message)) this.session.emit({ type: "queue_update", ...this.queue });
		// 首条消息和已出队的消息都按投递时的模型处理图片。
		if (typeof message.content === "string") return;
		const images = message.content.filter(block => block.type === "image");
		if (images.length) message.content = await this.promptContent(contentText(message.content, ""), images);
	}

	clearQueue() {
		const snapshot = this.queue;
		this.queued.clear();
		this.session.agent.clearAllQueues();
		this.session.emit({ type: "queue_update", ...this.queue });
		return snapshot;
	}

	private async discloseSkill(text: string) {
		const invocation = parseSkillInvocation(text);
		if (!invocation) return text;
		try {
			const result = await executeSkillLoad(this.session, this.session.sessionManager, { loadedBy: "manual", candidate: findSkill(this.session.skills, invocation.name) });
			this.session.appendSkillContext(result);
			return invocation.text || undefined;
		} catch (error) {
			this.session.bindings.notify(error instanceof Error ? error.message : "skill loading failed.", "error");
		}
	}

	private async promptContent(text: string, images: ImageContent[]): Promise<UserMessage["content"]> {
		const resize = this.session.model?.inputLimits?.images?.resize;
		const normalizedImages: ImageContent[] = [];
		const hints: string[] = [];
		for (const image of images) {
			const processed = await processImage(Buffer.from(image.data, "base64"), image.mimeType, {
				autoResizeImages: this.session.settingsManager.getImageAutoResize(),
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

	async preparePrompt(text: string, options?: PromptOptions): Promise<string | undefined> {
		const task = await this.discloseSkill(text);
		if (task === undefined) return;
		return options?.expandPromptTemplates === false ? task : expandPromptTemplate(task, this.session.promptTemplates);
	}

	async validateModelAndAuth(): Promise<void> {
		const { model, modelRuntime } = this.session;
		if (!model) throw new Error(formatNoModelSelectedMessage());
		const { provider } = model;
		if (modelRuntime.hasConfiguredAuth(provider) || await modelRuntime.checkAuth(provider)) return;
		throw new Error(formatNoApiKeyFoundMessage(provider));
	}

	async tryExecuteCommand(text: string): Promise<boolean> {
		const spaceIndex = text.indexOf(" ");
		const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
		const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1);

		if (commandName === "mcp" && this.session.mcp.command) { await this.session.mcp.command.handler(args); return true; }
		const workspace = this.session.tools.commands.find(c => c.name === commandName);
		const command = this.session.bindings.commands.find(c => c.name === commandName);
		if (!workspace && !command) return false;

		try {
			if (workspace) await workspace.handler(args, this.session.tools.context());
			else if (command) await command.handler(args, this.session.bindings.context());
			return true;
		} catch (err) {
			this.session.bindings.notify(`command:${commandName}: ${err}`, "error");
			return true;
		}
	}
}
