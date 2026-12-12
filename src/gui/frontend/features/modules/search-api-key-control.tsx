import { useCallback, useContext, useState, type ComponentProps } from "react";
import type { GlobalQuery, Query } from "../../../../harness/runtime/presentation/protocol/queries.ts";
import { ContentVisible } from "@/ui/collapsible.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { useRemote } from "@/connection/use-remote.ts";
import { SettingsRow } from "@/forms/settings-controls.tsx";

export function SearchApiKeyRow({ config, query, children, ...row }: ComponentProps<typeof SettingsRow> & {
	config: string; query: Query<GlobalQuery>;
}) {
	const visible = useContext(ContentVisible);
	const [editing, setEditing] = useState(false);
	const load = useCallback(() => query({ query: "searchApiKeyAvailable", config }), [query, config]);
	const { result } = useRemote(load, visible && !editing);
	return <SettingsRow {...row} layout="fluid" labelStatus={<Feedback compact message={result.state === "ready" && !result.value ? "读取失败" : ""} />}>
		<div className="search-api-key-control" onFocusCapture={() => setEditing(true)}
			onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setEditing(false); }}>
			{children}
			<Feedback compact message={result.state === "error" ? result.message : ""} tone="error" />
		</div>
	</SettingsRow>;
}
