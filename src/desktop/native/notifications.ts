import { Notification, type BrowserWindow } from "electron";
import type { ClientAttention } from "../../protocol/schema.ts";
import type { Attention } from "../../harness/integrations/attention.ts";
import { notificationContent } from "../../gui/shared/notification.ts";

const active = new Set<Notification>();

/** 窗口焦点由主进程读取，订阅建立后重新上报。 */
export function trackDesktopAttention(window: BrowserWindow, report: (value: ClientAttention) => void): () => void {
	const update = () => report({
		focused: window.isFocused() && window.isVisible() && !window.isMinimized(),
		destination: "desktop",
	});
	window.on("focus", update).on("blur", update).on("minimize", update)
		.on("restore", update).on("show", update).on("hide", update);
	return update;
}

export function showDesktopNotification(window: BrowserWindow, event: Attention, icon: string, open: () => void): void {
	if (event.kind === "approval" && !window.isFocused()) window.flashFrame(true);
	if (!Notification.isSupported()) return;
	const notification = new Notification({ ...notificationContent(event), icon });
	const remove = () => active.delete(notification);
	active.add(notification);
	notification.once("close", remove);
	notification.once("failed", remove);
	notification.once("click", () => { remove(); open(); });
	notification.show();
}
