import { SelectList, fuzzyFilter, truncateToWidth, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { line, type Theme } from "./theme.ts";

export type Choice = {
	id?: string;
	label: string;
	description?: string;
	detail?: string;
	value?: string;
	isDefault?: boolean;
	rank?: number;
	run(): void;
} & (
	| { kind: "action" }
	| { kind: "toggle"; checked: boolean; use?(): void }
	| { kind: "pick"; checked: boolean; setDefault(): void }
);

export interface ChoiceMenu {
	choices: Choice[];
	scoped?: Choice[];
	search?: string;
	initialSearch?: string;
	initialId?: string;
	spaceInSearch?: boolean;
	manage?(focus?: string): void;
	shortcut?(key: string, id: string, choices: Choice[]): boolean;
	hint?: string;
	save?: { label: string; run(): void };
}

export function measure(choices: Choice[], suffix = "  · 默认") {
	let primary = 0, secondary = 0, detail = 0;
	for (const item of choices) {
		const mark = item.value !== undefined || item.kind === "action" ? 0 : 2;
		primary = Math.max(primary, visibleWidth(line(item.label)) + mark);
		const extra = visibleWidth(line(item.value ?? item.description ?? "")) + (item.isDefault ? visibleWidth(suffix) : 0);
		secondary = Math.max(secondary, extra);
		detail = Math.max(detail, visibleWidth(line(item.detail ?? "")));
	}
	return { primary, secondary, width: Math.max(primary + secondary + 10, detail + 6) };
}

// 列表可能在按下和松开之间重建。新列表不能用旧坐标重新命中选项。
export class ClickList extends SelectList {
	private pressed = false;

	override handleMouse(event: TuiMouseEvent) {
		if (event.type === "click" && !this.pressed) return;
		const result = super.handleMouse(event);
		if (event.type === "press") this.pressed = !!result;
		if (event.type === "click") this.pressed = false;
		return result;
	}
}

export function filterChoices(menu: ChoiceMenu, query: string, scoped: boolean) {
	const source = scoped && menu.scoped ? menu.scoped : menu.choices;
	return fuzzyFilter(source, query, item => [
		item.id, item.label, item.description, item.detail, item.isDefault ? "默认 default" : "",
	].join(" "), item => (item.rank ?? 0) * 5);
}

export class ChoiceList extends ClickList {
	constructor(theme: Theme, readonly choices: Choice[], width: number, readonly page: number, select: (choice: Choice) => void) {
		const suffix = width < 46 ? " 默认" : "  · 默认";
		const { primary, secondary } = measure(choices, suffix);
		// 宽度不足时给名称分配约四成空间，短名称可以让出空白给服务名。
		const column = Math.min(primary, Math.max(Math.floor(width * 0.4), width - 6 - secondary));
		const render = (item: Choice) => {
			const { label, value, description, isDefault } = item;
			const mark = value !== undefined || item.kind === "action" ? ""
				: item.checked ? theme.good("✓ ") : item.kind === "toggle" ? theme.muted("○ ") : "  ";
			const name = mark + line(label);
			const badge = isDefault ? theme.warning(suffix) : "";
			const extra = line(value ?? description ?? "");
			if (!extra) return name + badge;
			const tone = value === undefined || item.kind === "toggle" && !item.checked ? theme.muted : theme.teal;
			const room = width - 6 - visibleWidth(badge);
			const split = Math.min(Math.max(visibleWidth(name), column), Math.max(1, room - Math.min(14, visibleWidth(extra))));
			const left = truncateToWidth(name, split, "…", true);
			const right = truncateToWidth(extra, room - split, "…");
			return left + "  " + tone(right) + badge;
		};
		const items = choices.map((choice, index) => ({ value: String(index), label: render(choice), choice }));
		super(items, page, theme.listTheme(() => width), {
			truncatePrimary: ({ text, maxWidth }) => truncateToWidth(text, maxWidth, "…"),
		});
		this.onSelect = item => select((item as typeof items[number]).choice);
	}

	get index() { return Number(this.getSelectedItem()?.value ?? -1); }
	get current() { return this.choices[this.index]; }
}
