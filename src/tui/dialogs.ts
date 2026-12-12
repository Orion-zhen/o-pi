import { Container, Input, Key, matchesKey, SelectList, Text, type Component, type OverlayOptions, type TUI } from "@earendil-works/pi-tui";
import { getSelectListTheme, theme, type Theme } from "./theme/theme.ts";
import type { DialogOptions } from "../harness/runtime/session/tool-context.ts";
import type { DialogUI } from "./render.ts";
import type { KeybindingsManager } from "./editor/keybindings.ts";

export class TerminalDialogs implements DialogUI {
	constructor(private tui: TUI, private keys: KeybindingsManager, private signal: AbortSignal,
		readonly notify: DialogUI["notify"], private waiting: (value: boolean) => void) {}

	custom<T>(create: (tui: TUI, colors: Theme, keys: KeybindingsManager, done: (value: T) => void) => Component & { dispose?(): void },
		options?: { overlay?: boolean; overlayOptions?: OverlayOptions }): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			this.signal.throwIfAborted();
			let closed = false;
			const close = () => {
				if (closed) return;
				closed = true;
				this.signal.removeEventListener("abort", cancel);
				handle.hide();
				component.dispose?.();
				this.waiting(false);
			};
			const cancel = () => { close(); reject(this.signal.reason); };
			const component = create(this.tui, theme, this.keys, value => { if (!closed) { resolve(value); queueMicrotask(close); } });
			const handle = this.tui.showOverlay(component, options?.overlayOptions ?? { width: "90%", maxHeight: "90%" });
			this.signal.addEventListener("abort", cancel, { once: true });
			this.waiting(true);
		});
	}

	select(title: string, values: string[], options?: DialogOptions) { return this.ask(title, values, options); }
	input(title: string, placeholder?: string, options?: DialogOptions) {
		return this.ask(placeholder ? title + " (" + placeholder + ")" : title, undefined, options);
	}

	private ask(title: string, values?: string[], options?: DialogOptions) {
		if (options?.signal?.aborted) return Promise.resolve(undefined);
		return this.custom<string | undefined>((tui, colors, _keys, done) => {
			const box = new Container();
			box.addChild(new Text(colors.bold(colors.fg("accent", title)), 1, 1));
			const input = new Input();
			const list = values && new SelectList(values.map(value => ({ value, label: value })), Math.max(2, tui.terminal.rows - 9), getSelectListTheme());
			if (list) {
				list.onSelect = item => done(item.value);
				list.onCancel = () => done(undefined);
				box.addChild(list);
			} else {
				input.onSubmit = done;
				box.addChild(input);
			}
			const cancel = () => done(undefined);
			const timer = options?.timeout ? setTimeout(cancel, options.timeout) : undefined;
			options?.signal?.addEventListener("abort", cancel, { once: true });
			return {
				handleInput(data: string) {
					if (matchesKey(data, Key.escape) || matchesKey(data, "ctrl+c")) return cancel();
					(list ?? input).handleInput(data);
				},
				render: width => box.render(width), invalidate: () => box.invalidate(),
				dispose() { clearTimeout(timer); options?.signal?.removeEventListener("abort", cancel); },
			};
		});
	}
}
