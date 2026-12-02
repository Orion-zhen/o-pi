import { StdinBuffer } from "@earendil-works/pi-tui";
import type { TuiHomePointerEffects } from "../../types.ts";

const FRAME_MS = 70;
const LONG_PRESS_MS = 450;
const MAX_PRESS_MS = 6_000;
const DOUBLE_CLICK_MS = 360;
const CLICK_DISTANCE = 2;
const EFFECT_MS = { ripple: 560, burst: 720, explode: 820 };

type Effect = keyof typeof EFFECT_MS;
interface Point { x: number; y: number }
interface HomeMouseEvent extends Point { button: number; release: boolean }
type Interaction = Point & { startedAt: number } & (
	| { kind: "press"; dragged: boolean }
	| { kind: Effect }
);

export interface HomePointerFrame extends Point {
	kind: "press" | "charge" | Effect;
	progress: number;
}

/** 被动观察 fullscreen 的 SGR 鼠标输入，拖动仍交给 Pi 原生选择。 */
export class HomePointerController {
	private readonly buffer = new StdinBuffer();
	private interaction: Interaction | undefined;
	private previousClick: (Point & { at: number }) | undefined;
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(private readonly effects: Exclude<TuiHomePointerEffects, "off">, private readonly requestRender: () => void) {
		this.buffer.on("data", this.handleInput);
		process.stdin.on("data", this.handleRawInput);
	}

	getFrame(): HomePointerFrame | undefined {
		const state = this.interaction;
		if (!state) return undefined;
		const elapsed = Math.max(0, Date.now() - state.startedAt);
		const { x, y, kind } = state;
		if (state.kind === "press") {
			if (state.dragged) return undefined;
			if (this.effects === "click-hold" && elapsed >= LONG_PRESS_MS) {
				return { x, y, kind: "charge", progress: ((elapsed - LONG_PRESS_MS) % 900) / 900 };
			}
			return { x, y, kind, progress: Math.min(1, elapsed / LONG_PRESS_MS) };
		}
		const duration = EFFECT_MS[state.kind];
		return elapsed < duration ? { x, y, kind, progress: elapsed / duration } : undefined;
	}

	dispose(): void {
		clearInterval(this.timer);
		process.stdin.off("data", this.handleRawInput);
		this.buffer.off("data", this.handleInput);
		this.buffer.destroy();
	}

	private readonly handleRawInput = (data: string | Buffer): void => this.buffer.process(data);

	private readonly handleInput = (data: string): void => {
		const event = parseSgrMouseEvent(data);
		if (!event || (event.button & 64) !== 0) return;
		const button = event.button & 3;
		const state = this.interaction;
		if ((event.button & 32) !== 0) {
			if (state?.kind === "press" && button === 0 && !state.dragged && distance(state, event) > CLICK_DISTANCE) {
				state.dragged = true;
				this.requestRender();
			}
			return;
		}
		const { x, y } = event;
		const now = Date.now();
		if (event.release) {
			if (state?.kind !== "press" || (button !== 0 && button !== 3)) return;
			if (state.dragged || distance(state, event) > CLICK_DISTANCE) {
				this.previousClick = undefined;
				this.stopInteraction();
			} else {
				const kind = this.releaseEffect(event, now, now - state.startedAt);
				this.previousClick = kind === "ripple" ? { x, y, at: now } : undefined;
				this.interaction = { x, y, startedAt: now, kind };
			}
		} else {
			if (button !== 0) return;
			this.interaction = { kind: "press", x, y, startedAt: now, dragged: false };
			this.timer ??= setInterval(this.tick, FRAME_MS).unref();
		}
		this.requestRender();
	};

	private releaseEffect(point: Point, now: number, heldFor: number): Effect {
		if (this.effects === "click-hold" && heldFor >= LONG_PRESS_MS) return "explode";
		const previous = this.previousClick;
		return previous && now - previous.at <= DOUBLE_CLICK_MS && distance(previous, point) <= CLICK_DISTANCE ? "burst" : "ripple";
	}

	private readonly tick = (): void => {
		const state = this.interaction;
		if (state && Date.now() - state.startedAt >= (state.kind === "press" ? MAX_PRESS_MS : EFFECT_MS[state.kind])) {
			this.stopInteraction();
		}
		this.requestRender();
	};

	private stopInteraction(): void {
		this.interaction = undefined;
		clearInterval(this.timer);
		this.timer = undefined;
	}
}

function parseSgrMouseEvent(data: string): HomeMouseEvent | undefined {
	const match = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(data);
	if (!match) return undefined;
	const button = Number(match[1]);
	const x = Number(match[2]);
	const y = Number(match[3]);
	if (![button, x, y].every(Number.isSafeInteger) || x < 1 || y < 1) return undefined;
	return { button, x: x - 1, y: y - 1, release: match[4] === "m" };
}

function distance(left: Point, right: Point): number {
	return Math.max(Math.abs(left.x - right.x), Math.abs(left.y - right.y));
}
