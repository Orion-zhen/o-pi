import { homedir } from "node:os";
import { sep } from "node:path";
import { HStack, MouseRegion, sliceByColumn, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { canResumeSession } from "../../client/interrupt.ts";
import { readResult } from "../../client/latest-request.ts";
import { bold, branchIcon, line, type Theme } from "../ui/theme.ts";
import type { Workbench } from "./workbench.ts";

function status({ muted, danger, warning, accent, good }: Theme, history: Workbench["history"]) {
	if (!history) return muted("○ 加载中");
	if ("connectionError" in history) return danger("● 离线只读");
	if (history.remoteDisconnected) return danger("● 已断开");
	if (history.compacting) return warning(history.compacting.kind === "branchSummary" ? "◐ 总结中" : "◐ 压缩中");
	if (history.retrying) return warning("◐ 重试中");
	if (history.running) return accent("● 运行中");
	if (history.canResume) return warning(canResumeSession(history) ? "Ⅱ 已暂停 · 空行回车继续" : "Ⅱ 已暂停");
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
	private branch: string | null = null;

	constructor(private ui: Workbench) {
		super([], { gap: 1 });
		this.addChild(button(() => "  " + bold(line(ui.history?.name || "会话")), () => ui.activate("sessions")), { minSize: 12, maxSize: 36 });
		this.addChild(button(width => this.location(width), () => ui.activate("files")),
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

	resetBranch() { this.branch = null; }

	async refreshBranch(cwd: string) {
		const { client, requests, session } = this.ui;
		const branch = await readResult(() => requests.workspace.query({ query: "workspaceBranch", cwd }));
		if (this.ui.session !== session || client.closed) return;
		this.branch = branch.state === "ready" ? branch.value : null;
		if (branch.state === "error") this.ui.flash(line(branch.message));
		this.ui.requestRender();
	}
}
