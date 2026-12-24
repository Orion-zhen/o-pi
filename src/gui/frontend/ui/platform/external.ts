import type { MouseEvent } from "react";
import { androidRequest } from "../../../shared/protocol/android.ts";

export function systemBrowser() {
	const bridge = window.opiAndroid;
	if (bridge) return async (url: string) => androidRequest(bridge, { kind: "external", url });
	return window.opi?.openExternal;
}

export function externalLink(href: string, onError?: (message: string) => void) {
	return {
		href, target: "_blank", rel: "noreferrer",
		onClick(event: MouseEvent) {
			const open = systemBrowser();
			if (!open) return;
			event.preventDefault();
			const request = open(href);
			if (onError) void request.catch((error: unknown) => onError(String(error)));
		},
	};
}

export interface ExternalNavigation {
	open(url: string): void | Promise<void>;
	cancel?(): void;
}

export function prepareExternal(title: string, message: string): ExternalNavigation {
	const open = systemBrowser();
	if (open) return { open };
	let popup = window.open("about:blank", "_blank");
	if (popup) {
		popup.opener = null;
		popup.document.title = title;
		popup.document.body.textContent = message;
	}
	return {
		open(url) {
			if (popup && !popup.closed) popup.location.replace(url);
			popup = null;
		},
		cancel() {
			popup?.close();
			popup = null;
		},
	};
}
