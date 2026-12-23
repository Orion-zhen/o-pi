import { useEffect, useEffectEvent, useMemo, useState } from "react";
import type { CatalogQuery, Query } from "../../../../../protocol/queries.ts";
import { connectionKey } from "../../../../../harness/models/discovery/service-connection.ts";
import type { ServiceView } from "./settings-view.ts";
import type { DraftProvider } from "./model-settings.ts";
import type { ModelServiceCatalog, ModelServiceConnection } from "../../../../../protocol/config/model-services.ts";

export interface CatalogSession {
	snapshot: { sessionId: string; modelServicesRevision: number; canSubmit: boolean };
	query: Query<CatalogQuery | { query: "modelServiceProtocols" }>;
}
export type ServiceConnectionState = ModelServiceConnection | { status: "unchecked" | "checking" | "unsaved" | "check-failed" };
type CatalogState = Omit<ModelServiceCatalog, "connection"> & { connection: ServiceConnectionState };

export function useServiceCatalog({ service, session, savedConfig, disabled }: {
	service: ServiceView;
	session: CatalogSession | null;
	savedConfig: DraftProvider | undefined;
	disabled: boolean;
}) {
	const { id, config, view } = service;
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
	const canRetry = !disabled && !view.missing && session?.snapshot.canSubmit === true && connection.status !== "checking";

	async function retry() {
		if (!query || !canRetry) return;
		const pending = { ...current, scope, connection: { status: "checking" as const }, candidates, reloadRequired };
		setState(pending);
		let result: CatalogState;
		try {
			const preview = draft && { ...config, models: view.models.filter(model => model.api).map(model => model.configured) };
			result = await query({ query: "modelServiceCatalog", provider: id, ...(preview && { draft: preview }) });
		} catch {
			result = { connection: { status: "check-failed" }, candidates: [], reloadRequired };
		}
		setState(previous => previous === pending ? { scope, ...result } : previous);
	}
	const autoCheck = useEffectEvent(retry);
	useEffect(() => {
		if (canRetry && connection.status === "unchecked") void autoCheck();
	}, [scope, canRetry, connection.status]);
	return { connection, candidates, reloadRequired, canRetry, retry };
}

export type ServiceCatalogState = ReturnType<typeof useServiceCatalog>;
