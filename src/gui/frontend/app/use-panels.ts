import { useCallback, useLayoutEffect, useState } from "react";
import type { ClientQueryResults, Query } from "../../../protocol/queries.ts";
import { isTouchInput } from "@/ui/input-mode.ts";

export type SessionTab = "tree" | "stats" | "telemetry";
export type ViewPanel =
	| { kind: "system"; text: string }
	| { kind: "usage"; value: ClientQueryResults["usage"] | "loading" }
	| { kind: "settings" } | { kind: "model" | "tools" | "auth" | "help" };
type PendingPanel = { kind: "pending"; report: "usage" | "system"; mobile: boolean };

export function usePanels(sessionId: string | null) {
	const [active, setPanel] = useState<ViewPanel | PendingPanel>();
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
	useLayoutEffect(() => {
		setChild(undefined);
		setPanel(panel => panel?.kind === "settings" ? panel : undefined);
	}, [sessionId]);
	const openReport = useCallback(async (query: Query, report: PendingPanel["report"], mobile = false) => {
		const pending: PendingPanel = { kind: "pending", report, mobile };
		setPanel(pending);
		let result: ViewPanel | undefined;
		try {
			result = report === "usage" ? { kind: "usage", value: await query({ query: "usage" }) }
				: { kind: "system", text: await query({ query: "systemPrompt" }) };
		} finally {
			// 关闭面板、切换会话或打开其他面板后，迟到的响应不再生效。
			setPanel(current => current === pending ? result : current);
		}
	}, []);
	const usageLoading = active?.kind === "pending" && active.report === "usage";
	const panel: ViewPanel | undefined = active?.kind !== "pending" ? active
		: usageLoading && active.mobile ? { kind: "usage", value: "loading" } : undefined;
	const updateUsage = (value: ClientQueryResults["usage"]) => setPanel(current => current === panel ? { kind: "usage", value } : current);
	return { child: child?.sessionId === sessionId ? child : undefined, openSubagent, closeSubagent, panel, setPanel, closePanel, openReport, updateUsage, usageLoading, sessionTab, activeTab, selectTab, sessionPanelOpen, setSessionPanelOpen };
}

export function inspectorTab(panels: Pick<ReturnType<typeof usePanels>, "activeTab" | "sessionTab" | "child">, offline: boolean, preview: boolean) {
	if (panels.activeTab === "child" && panels.child) return "child";
	if (offline) return "tree";
	return panels.activeTab === "file" && preview ? "file" : panels.sessionTab;
}
