import { useCallback, useLayoutEffect, useState } from "react";
import type { ClientQueryResults, Query } from "../../../../protocol/queries.ts";

export type ViewPanel =
	| { kind: "system"; text: string }
	| { kind: "usage"; value: ClientQueryResults["usage"] | "loading" }
	| { kind: "settings" } | { kind: "model" | "tools" | "auth" | "help" };
type PendingPanel = { kind: "pending"; report: "usage" | "system"; mobile: boolean };

export function usePanels(sessionId: string | null) {
	const [active, setPanel] = useState<ViewPanel | PendingPanel>();
	const closePanel = useCallback(() => setPanel(undefined), []);
	useLayoutEffect(() => {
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
	return { panel, setPanel, closePanel, openReport, updateUsage, usageLoading };
}
