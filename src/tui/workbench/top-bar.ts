import { homedir } from "node:os";
import { sep } from "node:path";
import { HStack, MouseRegion, sliceByColumn, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { readWorkspaceBranch } from "../../gui/host/workspace/workspace-git.ts";
import type { GuiSnapshot } from "../../gui/shared/protocol/state.ts";
import { bold, branchIcon, line, type Theme } from "../ui/theme.ts";
import type { Workbench } from "./workbench.ts";

function status({ muted, danger, warning, accent, good }: Theme, history: Workbench["history"]) {
	if (!history) return muted("○ 加载中");
	if ("connectionError" in history) return danger("● 离线只读");
	if (history.remoteDisconnected) return danger("● 已断开");
	if (history.compacting) return warning(history.compacting.kind === "branchSummary" ? "◐ 总结中" : "◐ 压缩中");
	if (history.retrying) return warning("◐ 重试中");
	if (history.running || history.bashCommand !== null) return accent("● 运行中");
	return good("●") + muted(" 就绪");
}

function button(label: (width: number) => string, click: () => void) {
	return new MouseRegion({
		render: width => [truncateToWidth(label(width), width, "…")],
		invalidate() {},
	}, event => {
		if (event.button !== "left" || event.type !== "click" && event.type !== "press") return;
		if (event.type === "click") click();
		return { handled: true };
	});
}

export class TopBar extends HStack {
	private branch = "";

	constructor(private ui: Workbench) {
		super([], { gap: 1 });
		this.addChild(button(() => "  " + bold(line(ui.history?.name || "会话")), () => ui.activate("sessions")), { minSize: 12, maxSize: 36 });
		this.addChild(button(width => this.location(width), () => this.refreshBranch(true)),
			{ grow: 1, shrink: 2, minSize: 14, visible: ({ width }) => width >= 42 });
		this.addChild(button(() => status(ui.theme, ui.history), () => ui.activate("stats")), { shrink: 0 });
		this.addChild(button(() => ui.theme.accent(" 面板 "), () => ui.activate("panel")), { shrink: 0 });
	}

	private location(width: number) {
		const { muted, teal } = this.ui.theme;
		const cwd = this.ui.session?.cwd ?? "";
		const branch = this.branch ? teal(`  ${branchIcon} ` + truncateToWidth(line(this.branch), Math.floor(width / 2) - 3, "…")) : "";
		const space = width - visibleWidth(branch);
		const home = homedir();
		const path = line(cwd.startsWith(home + sep) ? "~" + cwd.slice(home.length) : cwd);
		const size = visibleWidth(path);
		if (size <= space) return muted(path) + branch;
		const tail = sliceByColumn(path, size - space + 1, space - 1, true);
		return muted("…" + tail.replace(/^[^/\\]+(?=[/\\])/, "")) + branch;
	}

	update(previous: GuiSnapshot | null) {
		const { snapshot } = this.ui;
		if (!snapshot) this.branch = "";
		else if (!previous || previous.running && !snapshot.running || previous.bashCommand !== null && snapshot.bashCommand === null) {
			void this.refreshBranch();
		}
	}

	private async refreshBranch(show = false) {
		const { client } = this.ui;
		const { selected, host } = client;
		if (!selected || client.closed) return;
		const task = selected.withWorktree(client, tree => readWorkspaceBranch(tree, host.workbenchSignal));
		const branch = await host.track(task).catch(() => "");
		if (client.selected !== selected || client.closed) return;
		this.branch = branch;
		if (show) this.ui.popups.show({ title: "工作区", text: [selected.cwd, branch].filter(Boolean).join("\n") });
		this.ui.requestRender();
	}
}
