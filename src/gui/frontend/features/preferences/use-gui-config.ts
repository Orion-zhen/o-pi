import { useCallback, useEffect, useState } from "react";
import { androidColors } from "@/connection/android.ts";
import type { GlobalQuery, Query } from "../../../../protocol/queries.ts";
import type { GuiConfigDocument } from "../../../../protocol/config/preferences.ts";
import { usePreferences } from "./use-preferences.ts";
import { LatestRequest } from "../../../../client/latest-request.ts";
import { useWindowRefresh } from "@/connection/use-window-refresh.ts";

export function useGuiConfig(connected: boolean, query: Query<GlobalQuery>, reportError: (message: string) => void) {
	const [document, setDocument] = useState<GuiConfigDocument>();
	const [request] = useState(() => new LatestRequest());
	const accept = useCallback((value: GuiConfigDocument) => { request.cancel(); setDocument(androidColors(value)); }, [request]);
	const refresh = useCallback(() => request.run(() => query({ query: "guiConfig" }), result => {
		if (result.state === "ready") setDocument(androidColors(result.value));
		else reportError(result.message);
	}), [query, reportError, request]);
	useEffect(() => () => request.cancel(), [connected, refresh, request]);
	useWindowRefresh(connected, refresh);
	usePreferences(document?.state === "ready" ? document.value : undefined, reportError);
	return { document, accept, refresh };
}
