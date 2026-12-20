import { isRemoteLocation } from "../../../../harness/workspace/remote/connections/target.ts";
import type { HTMLAttributes } from "react";
import { copyMenu, hasTextSelection } from "@/ui/copy-menu.ts";

export function nativeFileEvents(cwd: string, path: string, file: boolean, report: (message: string) => void): HTMLAttributes<HTMLElement> {
	const desktop = window.opi;
	if (!desktop) return {};
	if (isRemoteLocation(cwd)) return { onContextMenu: copyMenu(path) };
	return {
		draggable: file,
		onContextMenu(event) {
			if (hasTextSelection()) return;
			event.preventDefault(); event.stopPropagation();
			void desktop.fileMenu(cwd, path).catch((error: unknown) => report(String(error)));
		},
		onDragStart(event) {
			event.preventDefault();
			if (file) void desktop.startDrag(cwd, path).catch((error: unknown) => report(String(error)));
		},
	};
}
