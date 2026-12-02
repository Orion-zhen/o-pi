import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TuiMathConfig } from "../../types.ts";

const IDLE_DELAY_MS = 750;

// SDK 重载时会重新创建扩展，但数学模块和后端仍属于同一进程。
let markdown: typeof import("./markdown.ts") | undefined;
let backend: Promise<void> | undefined;
let failureReported = false;

export class MathInitialization {
	private timer: ReturnType<typeof setTimeout> | undefined;
	private closed = false;
	private ready = false;

	constructor(private readonly ctx: ExtensionContext, private readonly config: TuiMathConfig, private readonly redraw: () => void) {
		markdown?.installMathMarkdownRenderer(config);
	}

	schedule(): void {
		this.cancel();
		if (!this.config.enabled || this.ready || failureReported) return;
		this.timer = setTimeout(() => { void this.initialize(); }, IDLE_DELAY_MS);
		this.timer.unref();
	}

	cancel(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
	}

	dispose(): void {
		this.closed = true;
		this.cancel();
		if (this.config.enabled) markdown?.installMathMarkdownRenderer({ ...this.config, enabled: false });
	}

	private isIdle(): boolean {
		return !this.closed && this.ctx.isIdle() && !this.ctx.hasPendingMessages();
	}

	private async initialize(): Promise<void> {
		if (!this.isIdle()) return;
		try {
			const renderer = markdown ??= await import("./markdown.ts");
			if (!this.isIdle()) return;
			renderer.installMathMarkdownRenderer(this.config);
			if (renderer.supportsDisplayMathImages()) await (backend ??= renderer.warmDisplayMathRenderer());
			this.ready = true;
			if (this.isIdle()) this.redraw();
		} catch (error) {
			if (this.closed || failureReported) return;
			failureReported = true;
			const message = error instanceof Error ? error.message : String(error);
			this.ctx.ui.notify(`Math renderer initialization failed: ${message}`, "warning");
		}
	}
}
