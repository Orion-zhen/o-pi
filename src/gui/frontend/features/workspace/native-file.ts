import { isRemoteLocation } from "../../../../harness/workspace/remote/connections/target.ts";
import type { HTMLAttributes } from "react";
import { copyMenu, hasTextSelection } from "@/ui/platform/copy-menu.ts";
import { androidRequest } from "../../../shared/protocol/android.ts";

export function nativeFileEvents(cwd: string, path: string, file: boolean, report: (message: string) => void): HTMLAttributes<HTMLElement> {
	const { opi: desktop, opiAndroid: android } = window;
	if (!desktop && !android) return {};
	if (isRemoteLocation(cwd)) return { onContextMenu: copyMenu(path) };
	return {
		draggable: !!desktop && file,
		onContextMenu(event) {
			if (hasTextSelection()) return;
			event.preventDefault(); event.stopPropagation();
			if (desktop) void desktop.fileMenu(cwd, path).catch((error: unknown) => report(String(error)));
			else if (android) androidRequest(android, file ? { kind: "menu", cwd, path } : { kind: "pin", path: `${cwd}/${path}` });
		},
		onDragStart(event) {
			event.preventDefault();
			if (desktop && file) void desktop.startDrag(cwd, path).catch((error: unknown) => report(String(error)));
		},
	};
}
