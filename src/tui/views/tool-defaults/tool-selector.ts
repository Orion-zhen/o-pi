import { DynamicBorder, type ExtensionCommandContext, type Theme } from "@earendil-works/pi-coding-agent";
import { Container, fuzzyFilter, getKeybindings, Input, Key, matchesKey, Spacer, Text, truncateToWidth, visibleWidth, type Focusable, type TUI } from "@earendil-works/pi-tui";
import { isEditableTool, type ToolSelectionItem, type ToolSelectorOptions } from "../../../harness/tool-defaults/types.ts";

const MAX_VISIBLE = 15;

function renderToolRow(tool: ToolSelectionItem, selected: boolean, nameWidth: number, width: number, theme: Theme): string {
	const icon = tool.enabled ? theme.fg("success", "✓") : theme.fg("dim", "✗");
	const cursor = selected ? theme.fg("accent", "→ ") : "  ";
	const name = truncateToWidth(tool.name, nameWidth, "");
	const label = !tool.enabled ? theme.fg("dim", name) : selected ? theme.fg("accent", name) : name;
	const leading = `${cursor}${icon} ${label}${" ".repeat(nameWidth - visibleWidth(name))}`;
	const remaining = width - visibleWidth(leading) - 2;
	if (remaining <= 0) return truncateToWidth(leading, width, "");
	const description = tool.name === "tool_search"
		? `Automatic discovery${tool.available ? "" : " (unavailable)"}.`
		: tool.available ? `[${tool.exposure}] ${tool.description}` : `${tool.description} (unavailable)`;
	return `${leading}  ${theme.fg("dim", truncateToWidth(description.replace(/[\r\n]+/gu, " ").trim(), remaining, ""))}`;
}

export function openToolSelector(ui: Pick<ExtensionCommandContext["ui"], "custom">, options: ToolSelectorOptions): Promise<void> {
	return ui.custom<void>((tui, theme, _keys, done) => new ToolSelectorComponent(tui, theme, options, done));
}

/** 切换立即影响会话，只有显式保存才写入默认配置。 */
class ToolSelectorComponent extends Container implements Focusable {
	private tools: ToolSelectionItem[];
	private filteredTools: ToolSelectionItem[];
	private selectedIndex = 0;
	private readonly searchInput = new Input();
	private readonly footerText: Text;
	private revision = 0;
	private persistedRevision = 0;
	private saving = false;

	get focused(): boolean { return this.searchInput.focused; }
	set focused(value: boolean) { this.searchInput.focused = value; }

	constructor(private readonly tui: TUI, private readonly theme: Theme, private readonly options: ToolSelectorOptions, private readonly close: () => void) {
		super();
		this.tools = options.tools;
		this.filteredTools = this.tools;
		this.addChild(new DynamicBorder(text => theme.fg("accent", text)));
		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.fg("accent", theme.bold("Tool Configuration")), 0, 0));
		this.addChild(new Text(theme.fg("muted", "Model tool selection, not permissions. Codemode/deferred stay callable."), 0, 0));
		this.addChild(new Spacer(1));
		this.addChild(this.searchInput);
		this.addChild(new Spacer(1));
		this.addChild({ render: width => this.renderList(width), invalidate() {} });
		this.addChild(new Spacer(1));
		this.footerText = new Text(this.footer(), 0, 0);
		this.addChild(this.footerText);
		this.addChild(new DynamicBorder(text => theme.fg("accent", text)));
	}

	handleInput(data: string): void {
		const keys = getKeybindings();
		if (keys.matches(data, "tui.select.up")) this.move(-1);
		else if (keys.matches(data, "tui.select.down")) this.move(1);
		else if (keys.matches(data, "tui.select.confirm") || (matchesKey(data, Key.space) && !this.searchInput.getValue())) this.toggleSelected();
		else if (matchesKey(data, Key.ctrl("s"))) void this.persist();
		else if (matchesKey(data, Key.ctrl("c")) && this.searchInput.getValue()) {
			this.searchInput.setValue("");
			this.refresh();
		} else if (matchesKey(data, Key.ctrl("c")) || matchesKey(data, Key.escape)) this.close();
		else {
			this.searchInput.handleInput(data);
			this.refresh();
		}
	}

	private move(delta: number): void {
		const count = this.filteredTools.length;
		if (count) this.selectedIndex = (this.selectedIndex + delta + count) % count;
	}

	private toggleSelected(): void {
		const tool = this.filteredTools[this.selectedIndex];
		if (!tool || !isEditableTool(tool)) return;
		this.tools = this.options.onChange(tool.name, !tool.enabled);
		this.revision++;
		this.refresh();
		this.footerText.setText(this.footer());
	}

	private async persist(): Promise<void> {
		if (!this.options.onPersist || this.saving) return;
		const revision = this.revision;
		this.saving = true;
		this.footerText.setText(this.footer());
		try {
			if (await this.options.onPersist()) this.persistedRevision = revision;
		} finally {
			this.saving = false;
			this.footerText.setText(this.footer());
			this.tui.requestRender();
		}
	}

	private refresh(): void {
		this.filteredTools = fuzzyFilter(this.tools, this.searchInput.getValue(), tool => `${tool.name} ${tool.description}`);
		this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, this.filteredTools.length - 1));
	}

	private renderList(width: number): readonly string[] {
		const tools = this.filteredTools;
		const muted = (text: string) => new Text(this.theme.fg("muted", text), 0, 0).render(width);
		if (!tools.length) return muted("  No matching tools");
		const start = Math.max(0, Math.min(this.selectedIndex - Math.floor(MAX_VISIBLE / 2), tools.length - MAX_VISIBLE));
		const nameWidth = Math.min(30, Math.max(...tools.map(tool => visibleWidth(tool.name))));
		const rows = tools.slice(start, start + MAX_VISIBLE).map((tool, i) => renderToolRow(tool, start + i === this.selectedIndex, nameWidth, width, this.theme));
		if (tools.length > MAX_VISIBLE) rows.push(...muted(`  (${this.selectedIndex + 1}/${tools.length})`));
		return rows;
	}

	private footer(): string {
		const enabled = this.tools.filter(tool => tool.enabled).length;
		const save = this.options.onPersist ? " · Ctrl+S save" : "";
		const state = !save ? "" : this.saving ? " · saving…" : this.revision !== this.persistedRevision ? " · (unsaved)" : "";
		return this.theme.fg("dim", `  Enter/Space toggle${save} · ${enabled}/${this.tools.length} enabled${state}`);
	}
}
