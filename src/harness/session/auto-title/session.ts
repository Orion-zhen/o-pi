import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { loadAutoTitleConfig, type AutoTitleConfig } from "./config.ts";

export type AutoTitleState = "generating" | "complete" | undefined;
export interface TitlePresentation {
	signal?: AbortSignal;
	changed?(state: AutoTitleState): void;
}

interface TitleSession {
	name(): string | undefined;
	rename(name: string): void;
	hasUserHistory(): boolean;
	branchMessages(): AgentMessage[];
	generate(config: AutoTitleConfig, messages: readonly AgentMessage[], signal: AbortSignal): Promise<string>;
	warn(message: string): void;
}

/** 首次用户消息真正进入会话后才命名。手动改名、重载和关闭使旧请求失效。 */
export class SessionTitle {
	private config: AutoTitleConfig | undefined;
	private eligible = false;
	private prompt: string | undefined;
	private pending: AbortController | undefined;

	constructor(private session: TitleSession, private ui: TitlePresentation) {}

	async start() {
		this.close();
		this.ui.changed?.(undefined);
		const config = this.config = await loadAutoTitleConfig();
		if (config.enabled && this.session.name() === undefined && !this.session.hasUserHistory()) this.eligible = true;
	}

	async generateNow() {
		if (!this.config) throw new Error("Auto-title configuration is unavailable.");
		this.eligible = false;
		await this.generate(this.config, this.session.branchMessages());
	}

	prepare(text: string | undefined) { this.prompt = text; }

	userMessage(timestamp: number) {
		const { eligible, config, prompt } = this;
		if (!eligible || !config || prompt === undefined) return;
		this.eligible = false;
		this.prompt = undefined;
		if (!prompt.trim() || this.session.name() !== undefined) return;
		void this.generate(config, [{ role: "user", content: prompt, timestamp }]).catch((error: unknown) => {
			this.session.warn(`Auto-title: ${error instanceof Error ? error.message : String(error)}`);
		});
	}

	private cancel() {
		this.prompt = undefined;
		if (!this.pending) return;
		this.pending.abort();
		this.pending = undefined;
		this.ui.changed?.(undefined);
	}

	rename() { this.eligible = false; this.cancel(); }
	close() { this.rename(); this.config = undefined; }

	private async generate(config: AutoTitleConfig, messages: readonly AgentMessage[]) {
		this.cancel();
		const name = this.session.name();
		const pending = new AbortController();
		this.pending = pending;
		this.ui.changed?.("generating");
		const signal = this.ui.signal ? AbortSignal.any([this.ui.signal, pending.signal]) : pending.signal;
		try {
			const title = await this.session.generate(config, messages, signal);
			if (signal.aborted || this.session.name() !== name) return;
			this.pending = undefined;
			let state: AutoTitleState;
			try { this.session.rename(title); state = "complete"; }
			finally { this.ui.changed?.(state); }
		} catch (error) {
			if (!signal.aborted) throw error;
		} finally {
			if (this.pending === pending) { this.pending = undefined; this.ui.changed?.(undefined); }
		}
	}
}
