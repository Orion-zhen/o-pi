import { useContext, useEffect, useState } from "react";
import type { ClientQueryResults } from "../../../../../protocol/queries.ts";
import { ContentVisible } from "@/ui/layout/collapsible.tsx";
import { payloadKey } from "../../../../../protocol/output-reference.ts";
import { usePayloadQuery } from "@/connection/query-context.ts";

export function useToolOutput<P>(id: string | undefined, preview: P) {
	const query = usePayloadQuery();
	const visible = useContext(ContentVisible);
	const [result, setResult] = useState<{ id: string; value: ClientQueryResults["toolOutput"] }>();
	const [error, setError] = useState("");
	const loaded = result?.id === id;
	useEffect(() => {
		if (!id || !visible || loaded) return;
		let cancelled = false;
		setError("");
		void query({ query: "toolOutput", id }).then(
			(value) => { if (!cancelled) setResult({ id, value }); },
			(error: unknown) => {
				if (cancelled) return;
				setResult(undefined);
				setError(String(error));
			},
		);
		return () => { cancelled = true; };
	}, [id, query, visible, loaded]);
	// 同一调用读取新进度时保留已有正文，避免加载占位符重挂详情并丢失展开状态。
	const value = result && id && payloadKey(result.id) === payloadKey(id) ? result.value : undefined;
	if (id && !value) return { state: "pending" as const, error };
	return { state: "ready" as const, value: value ?? preview };
}
