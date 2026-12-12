import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import type { ImageContent, TextContent, UserMessage } from "@earendil-works/pi-ai/compat";
import { parseSkillInvocation } from "../../context/skills/commands.ts";
import { executeSkillLoad, findSkill } from "../../context/skills/executor.ts";
import { SKILL_CONTEXT_MESSAGE } from "../../context/skills/types.ts";
import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from "../../models/auth/guidance.ts";
import { expandPromptTemplate } from "../../context/templates/template.ts";
import { processImage } from "../../platform/media/image/process.ts";
import type { PromptOptions } from "../options.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

export class SessionInput {
	constructor(private session: WorkspaceSession) {}

	private steeringMessages: string[] = [];
	private followUpMessages: string[] = [];
	private queuedMessagesWithImages = new WeakSet<AgentMessage>();

	async deliver(message: UserMessage) {
		const text = contentText(message.content, "");
		for (const queue of [this.steeringMessages, this.followUpMessages]) {
			const index = queue.indexOf(text);
			if (index === -1) continue;
			queue.splice(index, 1);
			this.emitQueueUpdate();
			break;
		}
		if (this.queuedMessagesWithImages.delete(message)) await this.normalizeQueuedMessageImages(message);
	}

	private emitQueueUpdate(): void {
		this.session.emit({
			type: "queue_update",
			steering: [...this.steeringMessages],
			followUp: [...this.followUpMessages],
		});
	}

	private async discloseSkill(text: string) {
		const invocation = parseSkillInvocation(text);
		if (!invocation) return text;
		try {
			const result = await executeSkillLoad(this.session, this.session.sessionManager, { loadedBy: "manual", candidate: findSkill(this.session.skills, invocation.name) });
			await this.session.sendCustomMessage({ customType: SKILL_CONTEXT_MESSAGE, content: result.content, display: true, details: result.details }, { triggerTurn: false });
			return invocation.text || undefined;
		} catch (error) {
			this.session.bindings.notify(error instanceof Error ? error.message : "skill loading failed.", "error");
		}
	}

	async normalizePromptImages(
		images: ImageContent[] | undefined,
	): Promise<{ images: ImageContent[]; hints: string[] }> {
		if (!images) return { images: [], hints: [] };

		const normalizedImages: ImageContent[] = [];
		const hints: string[] = [];
		for (const image of images) {
			const resize = this.session.model?.inputLimits?.images?.resize;
			const processed = await processImage(Buffer.from(image.data, "base64"), image.mimeType, {
				autoResizeImages: this.session.settingsManager.getImageAutoResize(),
				...(resize && { resizeOptions: Object.fromEntries(Object.entries(resize).filter(([, value]) => value !== undefined)) }),
			});
			if (!processed.ok) {
				hints.push(processed.message);
				continue;
			}
			normalizedImages.push({ type: "image", data: processed.data, mimeType: processed.mimeType });
			hints.push(...processed.hints);
		}
		return { images: normalizedImages, hints };
	}

	async preparePrompt(
		text: string,
		options?: PromptOptions,
	): Promise<{ text: string; images: ImageContent[] | undefined } | undefined> {
		const task = await this.discloseSkill(text);
		if (task === undefined) return;
		const expandedText = options?.expandPromptTemplates === false ? task : expandPromptTemplate(task, this.session.promptTemplates);
		return { text: expandedText, images: options?.images };
	}

	async validateModelAndAuth(): Promise<void> {
		if (!this.session.model) {
			throw new Error(formatNoModelSelectedMessage());
		}

		const hasConfiguredAuth =
			this.session.modelRuntime.hasConfiguredAuth(this.session.model.provider) ||
			(await this.session.modelRuntime.checkAuth(this.session.model.provider)) !== undefined;
		if (!hasConfiguredAuth) {
			const isOAuth = this.session.modelRuntime.isUsingOAuth(this.session.model.provider);
			if (isOAuth) {
				throw new Error(
					`Authentication failed for "${this.session.model.provider}". ` +
						`Credentials may have expired or network is unavailable. ` +
						`Run '/login ${this.session.model.provider}' to re-authenticate.`,
				);
			}
			throw new Error(formatNoApiKeyFoundMessage(this.session.model.provider));
		}
	}

	async queuePrompt(
		text: string,
		images: ImageContent[] | undefined,
		options: PromptOptions | undefined,
	): Promise<void> {
		if (!options?.streamingBehavior) {
			throw new Error(
				"Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
			);
		}
		if (options.streamingBehavior === "followUp") {
			await this.queueFollowUp(text, images);
		} else {
			await this.queueSteer(text, images);
		}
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

	private async queueSteer(text: string, images?: ImageContent[]): Promise<void> {
		this.steeringMessages.push(text);
		this.emitQueueUpdate();
		const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
		if (images) {
			content.push(...images);
		}
		const message: AgentMessage = { role: "user", content, timestamp: Date.now() };
		if (images?.length) this.queuedMessagesWithImages.add(message);
		this.session.agent.steer(message);
	}

	private async queueFollowUp(text: string, images?: ImageContent[]): Promise<void> {
		this.followUpMessages.push(text);
		this.emitQueueUpdate();
		const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
		if (images) {
			content.push(...images);
		}
		const message: AgentMessage = { role: "user", content, timestamp: Date.now() };
		if (images?.length) this.queuedMessagesWithImages.add(message);
		this.session.agent.followUp(message);
	}

	private async normalizeQueuedMessageImages(message: UserMessage): Promise<void> {
		if (typeof message.content === "string") return;
		const [first, ...rest] = message.content;
		if (first?.type !== "text") return;
		const images = rest.filter((block): block is ImageContent => block.type === "image");
		const normalized = await this.normalizePromptImages(images);
		const text = normalized.hints.length > 0 ? `${first.text}\n\n${normalized.hints.join("\n")}` : first.text;
		message.content = [
			{ type: "text", text },
			...rest.filter((block) => block.type !== "image"),
			...normalized.images,
		];
	}

	clearQueue(): { steering: string[]; followUp: string[] } {
		const steering = [...this.steeringMessages];
		const followUp = [...this.followUpMessages];
		this.steeringMessages = [];
		this.followUpMessages = [];
		this.session.agent.clearAllQueues();
		this.emitQueueUpdate();
		return { steering, followUp };
	}

	getSteeringMessages(): readonly string[] {
		return this.steeringMessages;
	}

	getFollowUpMessages(): readonly string[] {
		return this.followUpMessages;
	}
}
