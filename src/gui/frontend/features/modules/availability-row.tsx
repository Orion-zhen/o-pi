import { useCallback, useContext, useState, type ComponentProps } from "react";
import type { GlobalQuery, Query } from "../../../../protocol/queries.ts";
import { ContentVisible } from "@/ui/layout/collapsible.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { useRemote } from "@/connection/use-remote.ts";
import { SettingsRow } from "@/forms/settings-controls.tsx";

export function AvailabilityRow({ check, config, query, children, ...row }: ComponentProps<typeof SettingsRow> & {
	check: "bashAvailable" | "searchApiKeyAvailable"; config: string; query: Query<GlobalQuery>;
}) {
	const visible = useContext(ContentVisible);
	const [editing, setEditing] = useState(false);
	const load = useCallback(() => query({ query: check, config }), [query, check, config]);
	const { result } = useRemote(load, visible && !editing);
	const missing = check === "bashAvailable" ? "未找到" : "读取失败";
	return <SettingsRow {...row} layout="fluid" labelStatus={<Feedback compact message={result.state === "ready" && !result.value ? missing : ""} />}>
		<div className="flex flex-col gap-(--space-1)" onFocusCapture={() => setEditing(true)}
			onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setEditing(false); }}>
			{children}
			<Feedback compact message={result.state === "error" ? result.message : ""} tone="error" />
		</div>
	</SettingsRow>;
}
