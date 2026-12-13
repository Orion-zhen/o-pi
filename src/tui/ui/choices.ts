import { SelectList, fuzzyFilter, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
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
	shortcut?(key: string, list: ChoiceList): boolean;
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

// SelectList 处理翻页、鼠标按下与松开的配对。搜索时选最佳结果，后台更新时保留同一项。
export class ChoiceList extends SelectList {
	readonly choices: Choice[];

	constructor(theme: Theme, readonly menu: ChoiceMenu, query: string, scoped: boolean, width: number, readonly page: number, preferred?: string) {
		const source = scoped && menu.scoped ? menu.scoped : menu.choices;
		const choices = fuzzyFilter(source, query, item => [
			item.id, item.label, item.description, item.detail, item.isDefault ? "默认 default" : "",
		].join(" "), item => (item.rank ?? 0) * 5);
		const suffix = width < 46 ? " 默认" : "  · 默认";
		const { primary, secondary } = measure(choices, suffix);
		// 宽度不足时给名称分配约四成空间，短名称可以让出空白给服务名。
		const column = Math.min(primary, Math.max(Math.floor(width * 0.4), width - 6 - secondary));
		const items = choices.map((item, index) => {
			const { label, value, description, isDefault } = item;
			const mark = value !== undefined || item.kind === "action" ? ""
				: item.checked ? theme.good("✓ ") : item.kind === "toggle" ? theme.muted("○ ") : "  ";
			const name = mark + line(label);
			const badge = isDefault ? theme.warning(suffix) : "";
			const extra = line(value ?? description ?? "");
			if (!extra) return { value: String(index), label: name + badge };
			const tone = value === undefined || item.kind === "toggle" && !item.checked ? theme.muted : theme.teal;
			const room = width - 6 - visibleWidth(badge);
			const split = Math.min(Math.max(visibleWidth(name), column), Math.max(1, room - Math.min(14, visibleWidth(extra))));
			const left = truncateToWidth(name, split, "…", true);
			const right = truncateToWidth(extra, room - split, "…");
			return { value: String(index), label: left + "  " + tone(right) + badge };
		});
		super(items, page, theme.listTheme(() => width), {
			truncatePrimary: ({ text, maxWidth }) => truncateToWidth(text, maxWidth, "…"),
		});
		this.choices = choices;
		if (preferred) this.setSelectedIndex(choices.findIndex(item => (item.id ?? item.label) === preferred));
		else if (!query) this.setSelectedIndex(choices.findIndex(item => item.kind === "pick" && item.checked));
	}

	get index() { return Number(this.getSelectedItem()?.value ?? -1); }
	get current() { return this.choices[this.index]; }
}
