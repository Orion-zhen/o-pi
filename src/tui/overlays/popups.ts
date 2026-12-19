import type { AuthEvent } from "@earendil-works/pi-ai";
import type { OverlayHandle } from "@earendil-works/pi-tui";
import type { SessionDialog } from "../../protocol/dialogs.ts";
import type { SessionQuery } from "../../protocol/queries.ts";
import type { SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { WorkspaceState } from "../../client/workspace/workspace-state.ts";
import { FilePreviewView } from "./file-preview.ts";
import { Popup, type PopupContent } from "../ui/popup.ts";
import { line } from "../ui/theme.ts";
import type { Workbench } from "../workbench/workbench.ts";
import { authText, dialogContent } from "./dialogs.ts";
import { menuContent, type Menu } from "./menus.ts";
import { usageText } from "./usage.ts";

type PopupState = { kind: "popup" | "telemetry" } | { kind: "panel"; update?: (snapshot: SessionSnapshot) => void };

export class Popups {
	private current: PopupState & { view: Popup | FilePreviewView; handle: OverlayHandle } | undefined;
	private dialog: SessionDialog | undefined;
	private auth = "";
	private loginLink = "";

	constructor(private ui: Workbench) {}

	get kind() { return this.current?.kind; }
	get bounds() { return this.current?.handle.getBounds(); }

	private close = () => {
		if (this.current?.view instanceof FilePreviewView) this.current.view.dispose();
		this.current?.handle.hide();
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

	private present(view: Popup | FilePreviewView, state: PopupState = { kind: "popup" }) {
		this.close();
		this.current = { ...state, view, handle: this.ui.showOverlay(view, { get width() { return view.width; }, margin: 1 }) };
	}

	preview(scope: WorkspaceState, path: string, diff: boolean) {
		if (!this.dialog) this.present(new FilePreviewView(this.ui, scope, path, diff, this.close));
	}

	show(content: PopupContent, kind: PopupState["kind"] = "popup") {
		if (!this.dialog) this.present(new Popup(this.ui, content, this.close), { kind });
	}

	error(error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		if (this.dialog || this.kind === "panel") this.ui.flash(line(message));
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

	async report(query: Extract<SessionQuery, { query: "systemPrompt" | "usage" }>) {
		const { session, sessionId, client } = this.ui;
		const content = query.query === "systemPrompt"
			? { title: "系统提示词", text: await client.query(query, sessionId) }
			: { title: "用量", preferredWidth: 96, text: usageText(await client.query(query, sessionId)) };
		if (!this.current && this.ui.session === session && !client.closed) this.show({ kind: "text", ...content }, "panel");
	}

	panel(panel: Menu | { kind: "import" }, back?: () => void) {
		if (this.dialog) return;
		if (!this.ui.snapshot) return this.ui.flash("会话尚未就绪");
		if (panel.kind === "import") return this.show({
			kind: "field", title: "导入会话", placeholder: "JSONL 路径",
			submit: value => {
				const path = value.trim();
				if (path) this.ui.send({ action: "import", path });
			},
		}, "panel");
		// 子菜单返回时沿用原浮窗的输入和选中项，用最新快照刷新选项。
		const restore = () => {
			if (!this.ui.snapshot) return;
			update(this.ui.snapshot);
			this.present(view, { kind: "panel", update });
		};
		const render = (snapshot: SessionSnapshot) => menuContent(panel, snapshot, this.ui, child => this.panel(child, restore));
		const view = new Popup(this.ui, render(this.ui.snapshot), this.close, back);
		const update = (snapshot: SessionSnapshot) => view.update(render(snapshot));
		this.present(view, { kind: "panel", update });
		if (panel.kind === "model" || panel.kind === "scoped-models") this.ui.send({ action: "refreshModelCatalog" });
	}

	update() {
		const { snapshot } = this.ui;
		if (snapshot && this.current?.kind === "panel") this.current.update?.(snapshot);
	}

	updateDialog(dialog: SessionDialog | undefined) {
		const previous = this.dialog;
		if (previous === dialog) return;
		this.dialog = dialog;
		if (!dialog) return this.close();
		const content = dialogContent(dialog, this.auth, reply => this.ui.send({ action: "dialog", ...reply }));
		content.waitForDisplay = true;
		// 审查建议只更新选项，切换到输入或认证阶段时重新创建浮窗。
		if (this.current?.view instanceof Popup && previous?.id === dialog.id && content.kind === "menu") this.current.view.update(content);
		else this.present(new Popup(this.ui, content, this.close));
	}

	updateAuth(auth: AuthEvent | null) {
		if (!auth) {
			if (this.auth && !this.dialog) this.close();
			this.auth = this.loginLink = "";
			return;
		}
		const message = authText(auth);
		if (auth.type === "auth_url" || auth.type === "device_code") this.loginLink = message;
		this.auth = this.loginLink && message !== this.loginLink ? this.loginLink + "\n" + message : message;
		this.show({ kind: "text", title: "登录", text: this.auth, cancel: () => this.ui.send({ action: "cancelLogin" }) });
	}
}
