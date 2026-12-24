import { useEffect, useEffectEvent } from "react";
import type { DesktopCommand } from "../../../shared/protocol/desktop.ts";
import type { Navigation } from "../use-gui.ts";

export function useDesktop({ connected, sessionAction, setPanel, setError }: Pick<Navigation, "connected" | "sessionAction" | "setPanel" | "setError">) {
	const run = useEffectEvent((command: DesktopCommand) => {
		if (command === "settings") setPanel({ kind: "settings" });
		if (command === "new" && connected) void sessionAction?.({ action: "new" }).catch(setError);
	});
	useEffect(() => window.opi?.onCommand(run), []);
}
