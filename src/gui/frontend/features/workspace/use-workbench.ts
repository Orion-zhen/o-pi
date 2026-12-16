import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useSyncExternalStore } from "react";
import type { Query, WorkspaceQuery } from "../../../../protocol/queries.ts";
import { useWindowRefresh } from "@/connection/use-window-refresh.ts";
import { WorkspaceState, type WorkspacePane } from "../../../../client/workspace/workspace-state.ts";
import type { TreeEntry } from "../../../../client/workspace/workspace-tree-rows.ts";

export function useWorkbench(cwd: string, enabled: boolean, running: boolean, query: Query<WorkspaceQuery>) {
	const scope = useMemo(() => new WorkspaceState(cwd, query), [cwd, query]);
	const state = useSyncExternalStore(scope.subscribe, scope.read);
	const openFile = useCallback((path: string) => {
		if (enabled) scope.openFile(path);
	}, [scope, enabled]);
	const refresh = useCallback(() => {
		if (enabled) scope.refresh();
	}, [scope, enabled]);
	useEffect(() => () => scope.cancel(), [scope, refresh]);
	useWindowRefresh(enabled, refresh);
	const onRefresh = useEffectEvent(refresh);
	const wasRunning = useRef(running);
	useEffect(() => {
		if (wasRunning.current && !running) onRefresh();
		wasRunning.current = running;
	}, [running]);
	const closePreview = useCallback(() => scope.selectPreview(undefined), [scope]);
	const toggleDirectory = useCallback((entry: TreeEntry) => {
		if (enabled) scope.toggleDirectory(entry);
	}, [scope, enabled]);
	const controls = useMemo(() => ({
		setOnlyChanges: (onlyChanges: boolean) => scope.update({ onlyChanges }),
		setFilesOpen: (filesOpen: boolean) => scope.update({ filesOpen }),
		setPane: (pane: WorkspacePane) => scope.update({ pane }),
		collapseAll: () => scope.update({ expanded: new Set() }),
	}), [scope]);
	return useMemo(() => ({ ...state, ...controls, refresh, openFile, closePreview, toggleDirectory }),
		[state, controls, refresh, openFile, closePreview, toggleDirectory]);
}
export type WorkbenchView = ReturnType<typeof useWorkbench>;
