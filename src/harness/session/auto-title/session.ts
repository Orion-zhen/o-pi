import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { subagentChildMode } from "../../tools/subagent/constants.ts";
import { loadAutoTitleConfig, type AutoTitleConfig } from "./config.ts";

export type AutoTitleState = "generating" | "complete" | undefined;
export type AutoTitleGenerator = () => Promise<void>;
export interface TitlePresentation {
	signal?: AbortSignal;
	changed?(state: AutoTitleState): void;
	bind?(generate: AutoTitleGenerator | undefined): void;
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
	private eligible: AutoTitleConfig | undefined;
	private prompt: string | undefined;
	private pending: AbortController | undefined;

	constructor(private session: TitleSession, private ui: TitlePresentation) {}

	async start() {
		this.close();
		this.ui.changed?.(undefined);
		if (subagentChildMode()) return;
		const config = await loadAutoTitleConfig();
		if (config.enabled && this.session.name() === undefined && !this.session.hasUserHistory()) this.eligible = config;
		this.ui.bind?.(() => {
			this.eligible = undefined;
			return this.generate(config, this.session.branchMessages());
		});
	}

	prepare(text: string | undefined) { this.prompt = text; }

	userMessage(timestamp: number) {
		const { eligible, prompt } = this;
		if (!eligible || prompt === undefined) return;
		this.eligible = undefined;
		this.prompt = undefined;
		if (!prompt.trim() || this.session.name() !== undefined) return;
		void this.generate(eligible, [{ role: "user", content: prompt, timestamp }]).catch((error: unknown) => {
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

	rename() { this.eligible = undefined; this.cancel(); }
	close() { this.rename(); this.ui.bind?.(undefined); }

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
