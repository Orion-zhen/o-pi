import { isDeepStrictEqual } from "node:util";
import type { AuthEvent } from "@earendil-works/pi-ai";
import type { Component, OverlayHandle } from "@earendil-works/pi-tui";
import { readResult } from "../../client/latest-request.ts";
import type { SessionDialog } from "../../protocol/dialogs.ts";
import type { BoundQuery } from "../../protocol/queries.ts";
import type { SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { WorkspaceState } from "../../client/workspace/workspace-state.ts";
import { toolOutputText } from "../transcript/content.ts";
import { MenuPopup } from "../ui/menu-popup.ts";
import { PopupFrame, fieldPopup, textPopup, type PopupContent } from "../ui/popup.ts";
import { line } from "../ui/theme.ts";
import type { Workbench } from "../workbench/workbench.ts";
import { authText, dialogContent } from "./dialogs.ts";
import { FilePreviewView } from "./file-preview.ts";
import { menuContent, menuData, type Menu } from "./menus.ts";
import { usageText } from "./usage.ts";

type View = Component & { readonly width: number; cancel(): void; dispose?(): void };
interface PopupOptions {
	login?: true;
	report?: "telemetry";
	update?(snapshot: SessionSnapshot): void;
}

export class Popups {
	private current: PopupOptions & { view: View; handle: OverlayHandle } | undefined;
	private dialog: SessionDialog | undefined;
	private auth = "";
	private loginLink = "";

	constructor(private ui: Workbench) {}

	get open() { return !!this.current; }
	get activeReport() { return this.current?.report; }
	get bounds() { return this.current?.handle.getBounds(); }

	private close = () => {
		if (!this.current) return;
		this.current.view.dispose?.();
		this.current.handle.hide();
		this.current = undefined;
	};

	reset() {
		this.dialog = undefined;
		this.close();
	}

	handleOutsidePress() {
		if (!this.current) return false;
		if (!this.dialog) this.current.view.cancel();
		return true;
	}

	private present(view: View, options: PopupOptions = {}) {
		this.close();
		this.current = { ...options, view, handle: this.ui.showOverlay(view, { get width() { return view.width; }, margin: 1 }) };
	}

	preview(scope: WorkspaceState, path: string, diff: boolean) {
		if (!this.dialog) this.present(new FilePreviewView(this.ui, scope, path, diff, this.close));
	}

	private display(content: PopupContent, options?: PopupOptions) {
		const frame = new PopupFrame(this.ui, content, this.close, !!this.dialog);
		switch (content.kind) {
			case "text": return this.present(textPopup(frame), options);
			case "field": return this.present(fieldPopup(frame, content));
			case "menu": return this.present(new MenuPopup(frame, content));
		}
	}

	show(content: PopupContent, options?: PopupOptions) {
		if (!this.dialog) this.display(content, options);
	}

	error(error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		if (this.dialog || this.ui.hasOverlay()) this.ui.flash(line(message));
		else this.show({ kind: "text", title: "操作失败", text: message });
	}

	inputHistory() {
		const history = this.ui.snapshot?.inputHistory;
		if (!history?.length) return this.ui.flash("暂无输入历史");
		this.show({
			kind: "menu", title: "输入历史", search: "搜索历史输入 · 选中后插入光标处",
			choices: history.toReversed().map(text => ({ kind: "action", label: line(text), run: () => this.ui.insert(text) })),
		});
	}

	async report(query: Extract<BoundQuery, { query: "systemPrompt" | "usage" | "toolOutput" }>) {
		const { session, client } = this.ui;
		const result = await readResult(async () => {
			switch (query.query) {
				case "systemPrompt": return { title: "系统提示词", text: await this.ui.query(query) };
				case "usage": return { title: "用量", preferredWidth: 96, text: usageText(await this.ui.query(query)) };
				case "toolOutput": return { title: "工具输出", text: toolOutputText(await this.ui.query(query)) };
			}
		});
		if (client.closed || this.ui.session !== session) return;
		if (result.state === "error") return this.error(result.message);
		if (!this.ui.hasOverlay()) this.show({ kind: "text", ...result.value });
	}

	panel(panel: Menu, back?: () => void) {
		if (this.dialog) return;
		const { snapshot } = this.ui;
		if (!snapshot) return this.ui.flash("会话尚未就绪");
		const render = (value: SessionSnapshot) => menuContent(panel, value, this.ui, child => this.panel(child, restore));
		const content = render(snapshot);
		const frame = new PopupFrame(this.ui, content, this.close, false);
		const view = new MenuPopup(frame, content, back);
		let data = menuData(panel, snapshot);
		const update = (value: SessionSnapshot) => {
			const next = menuData(panel, value);
			if (isDeepStrictEqual(data, next)) return;
			data = next;
			view.update(render(value));
		};
		// 从子菜单返回时沿用原来的搜索词和选中项。
		const restore = () => {
			if (!this.ui.snapshot) return;
			update(this.ui.snapshot);
			this.present(view, { update });
		};
		this.present(view, { update });
		if (panel.kind === "model" || panel.kind === "scoped-models") this.ui.send({ action: "refreshModelCatalog" });
	}

	update(snapshot: SessionSnapshot) { this.current?.update?.(snapshot); }

	updateDialog(dialog: SessionDialog | undefined) {
		const previous = this.dialog;
		if (previous === dialog) return;
		this.dialog = dialog;
		if (!dialog) return this.close();
		const content = dialogContent(dialog, this.auth, reply => this.ui.send({ action: "dialog", ...reply }));
		// 审查建议只更新选项，切换到输入或认证阶段时重新创建浮窗。
		if (previous?.id === dialog.id && content.kind === "menu" && this.current?.view instanceof MenuPopup) this.current.view.update(content);
		else this.display(content);
	}

	updateAuth(auth: AuthEvent | null) {
		if (!auth) {
			if (this.current?.login) this.close();
			this.auth = this.loginLink = "";
			return;
		}
		const message = authText(auth);
		if (auth.type === "auth_url" || auth.type === "device_code") this.loginLink = message;
		this.auth = this.loginLink && message !== this.loginLink ? this.loginLink + "\n" + message : message;
		this.show({ kind: "text", title: "登录", text: this.auth, cancel: () => this.ui.send({ action: "cancelLogin" }) }, { login: true });
	}
}
