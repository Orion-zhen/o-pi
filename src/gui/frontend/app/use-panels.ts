import { useCallback, useEffect, useState } from "react";
import type { ClientPanel } from "../../../protocol/panels.ts";
import { isTouchInput } from "@/ui/input-mode.ts";

export type SessionTab = "tree" | "stats" | "telemetry";
export type ViewPanel = ClientPanel | { kind: "usage"; value: "loading" }
	| { kind: "settings" } | { kind: "model" | "tools" | "auth" | "help" };

export function usePanels(sessionId: string | null) {
	const [panel, setPanel] = useState<ViewPanel>();
	const [sessionTab, setSessionTab] = useState<SessionTab>("tree");
	const [child, setChild] = useState<{ id: string; agent: string; trigger: HTMLButtonElement; sessionId: string | null }>();
	const [activeTab, setActiveTab] = useState<SessionTab | "file" | "child">("tree");
	const [sessionPanelOpen, setSessionPanelOpen] = useState(() => !isTouchInput());
	const selectTab = useCallback((tab: SessionTab | "file" | "child") => {
		setActiveTab(tab);
		if (tab !== "file" && tab !== "child") setSessionTab(tab);
	}, []);
	const openSubagent = useCallback((id: string, agent: string, trigger: HTMLButtonElement) => {
		setChild({ id, agent, trigger, sessionId }); setActiveTab("child"); setSessionPanelOpen(true);
	}, [sessionId]);
	const closeSubagent = () => {
		setChild(undefined); setActiveTab(sessionTab);
		requestAnimationFrame(() => child?.trigger.focus({ preventScroll: true }));
	};
	const closePanel = useCallback(() => setPanel(undefined), []);
	useEffect(() => {
		setChild(undefined);
		setPanel((panel) => panel?.kind === "settings" ? panel : undefined);
	}, [sessionId]);
	return { child: child?.sessionId === sessionId ? child : undefined, openSubagent, closeSubagent, panel, setPanel, closePanel, sessionTab, activeTab, selectTab, sessionPanelOpen, setSessionPanelOpen };
}

export function inspectorTab(panels: Pick<ReturnType<typeof usePanels>, "activeTab" | "sessionTab" | "child">, offline: boolean, preview: boolean) {
	if (panels.activeTab === "child" && panels.child) return "child";
	if (offline) return "tree";
	return panels.activeTab === "file" && preview ? "file" : panels.sessionTab;
}
