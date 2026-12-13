import type { AuthEvent } from "@earendil-works/pi-ai";
import type { OverlayHandle } from "@earendil-works/pi-tui";
import type { SessionDialog } from "../../protocol/dialogs.ts";
import type { SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { WorkspaceState } from "../../client/workspace/workspace-state.ts";
import { FilePreviewView } from "./file-preview.ts";
import { Popup, type PopupContent } from "../ui/popup.ts";
import { line } from "../ui/theme.ts";
import type { Workbench } from "../workbench/workbench.ts";
import { authText, dialogContent } from "./dialogs.ts";
import { menuContent, type Menu } from "./menus.ts";

type RenderMenu = (snapshot: SessionSnapshot) => PopupContent;

export class Popups {
	private current: { view: Popup | FilePreviewView; handle: OverlayHandle; render: RenderMenu | undefined } | undefined;
	private dialog: SessionDialog | undefined;
	private auth = "";
	private loginLink = "";

	constructor(private ui: Workbench) {}

	get handle() { return this.current?.handle; }

	private close = () => {
		if (this.current?.view instanceof FilePreviewView) this.current.view.dispose();
		this.handle?.hide();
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

	private present(view: Popup | FilePreviewView, render?: RenderMenu) {
		this.close();
		this.current = { view, render, handle: this.ui.showOverlay(view, { get width() { return view.width; }, margin: 1 }) };
	}

	preview(scope: WorkspaceState, path: string, diff: boolean) {
		if (!this.dialog) this.present(new FilePreviewView(this.ui, scope, path, diff, this.close));
	}

	show(content: PopupContent) {
		if (!this.dialog) this.present(new Popup(this.ui, content, this.close));
	}

	error(error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		if (this.dialog || this.current?.render) this.ui.flash(line(message));
		else this.show({ title: "操作失败", text: message });
	}

	inputHistory() {
		const history = this.ui.snapshot?.inputHistory;
		if (!history?.length) return this.ui.flash("暂无输入历史");
		this.show({
			title: "输入历史", search: "搜索历史输入 · 选中后插入光标处",
			choices: history.toReversed().map(text => ({ label: line(text), run: () => this.ui.insert(text) })),
		});
	}

	menu(panel: Menu, back?: () => void) {
		if (this.dialog) return;
		if (!this.ui.snapshot) return this.ui.flash("会话尚未就绪");
		// 子菜单返回时沿用原浮窗的输入和选中项，用最新快照刷新选项。
		const restore = () => {
			if (!this.ui.snapshot) return;
			view.update(render(this.ui.snapshot));
			this.present(view, render);
		};
		const render: RenderMenu = snapshot => menuContent(panel, snapshot, this.ui, child => this.menu(child, restore));
		const view = new Popup(this.ui, render(this.ui.snapshot), this.close, back);
		this.present(view, render);
		if (panel.kind === "model" || panel.kind === "scoped-models") this.ui.send({ action: "refreshModelCatalog" });
	}

	update() {
		const { snapshot } = this.ui;
		if (this.current?.render && snapshot && this.current.view instanceof Popup) this.current.view.update(this.current.render(snapshot));
	}

	updateDialog(dialog: SessionDialog | undefined) {
		const previous = this.dialog;
		if (previous === dialog) return;
		this.dialog = dialog;
		if (!dialog) return this.close();
		const content = dialogContent(dialog, this.auth, reply => this.ui.send({ action: "dialog", ...reply }));
		// 审查建议只更新选项，切换到输入或认证阶段时重新创建浮窗。
		if (this.current?.view instanceof Popup && previous?.id === dialog.id && content.choices) this.current.view.update(content);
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
		this.show({ title: "登录", text: this.auth, cancel: () => this.ui.send({ action: "cancelLogin" }) });
	}
}
