import { useEffect, useEffectEvent, useMemo, useState } from "react";
import type { CatalogQuery, Query } from "../../../../../harness/runtime/presentation/protocol/queries.ts";
import { catalogConfig, connectionKey } from "../../../../../harness/models/discovery/service-connection.ts";
import type { ConfigObject } from "../../../../../harness/models/config/document.ts";
import type { DraftProvider } from "./model-settings.ts";
import type { ModelServiceCatalog, ModelServiceConnection } from "../../../../../harness/runtime/presentation/config/model-services.ts";

export interface CatalogSession {
	snapshot: { sessionId: string; modelServicesRevision: number; canSubmit: boolean };
	query: Query<CatalogQuery>;
}
export type ServiceConnectionState = ModelServiceConnection | { status: "unchecked" | "checking" | "unsaved" | "check-failed" };
type CatalogState = Omit<ModelServiceCatalog, "connection"> & { connection: ServiceConnectionState };

export function useServiceCatalog({ id, session, savedConfig, config, disabled }: {
	id: string;
	session: CatalogSession | null;
	savedConfig: ConfigObject | undefined;
	config: DraftProvider;
	disabled: boolean;
}) {
	const query = session?.query;
	const saved = useMemo(() => ({ content: JSON.stringify(savedConfig), key: connectionKey(savedConfig) }), [savedConfig]);
	const key = useMemo(() => connectionKey(config), [config]);
	const draft = key !== saved.key;
	// 草稿编辑只使检测结果失效，待重载提示随已保存配置或会话变化。
	const revision = useMemo(() => Symbol(), [id, session?.snapshot.sessionId, session?.snapshot.modelServicesRevision, saved.content, query]);
	const scope = useMemo(() => ({ revision, key }), [revision, key]);
	const [state, setState] = useState<CatalogState & { scope: typeof scope }>();
	const current = state?.scope === scope ? state : undefined;
	const reloadRequired = state?.scope.revision === revision && state.reloadRequired;
	const connection: ServiceConnectionState = current?.connection ?? { status: session && draft ? "unsaved" : "unchecked" };
	const candidates = current?.candidates ?? [];
	const incomplete = config.api === "" || config.baseUrl === "";
	const canRetry = !disabled && !incomplete && session?.snapshot.canSubmit === true && connection.status !== "checking";

	async function retry() {
		if (!query || !canRetry) return;
		const pending = { scope, connection: { status: "checking" as const }, candidates, reloadRequired };
		setState(pending);
		let result: CatalogState;
		try {
			result = await query({ query: "modelServiceCatalog", provider: id, ...(draft && { draft: catalogConfig(config) }) });
		} catch {
			result = { connection: { status: "check-failed" }, candidates: [], reloadRequired };
		}
		setState(previous => previous === pending ? { scope, ...result } : previous);
	}
	const autoCheck = useEffectEvent(retry);
	useEffect(() => {
		if (canRetry && connection.status === "unchecked") void autoCheck();
	}, [scope, canRetry, connection.status]);
	return { connection, candidates, reloadRequired, draft, canRetry, retry };
}

export type ServiceCatalogState = ReturnType<typeof useServiceCatalog>;
