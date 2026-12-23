import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Query, WorkspaceQuery } from "../../../../protocol/queries.ts";
import { useWindowRefresh } from "@/connection/use-window-refresh.ts";
import { WorkspaceState } from "../../../../client/workspace/workspace-state.ts";
import type { TreeEntry } from "../../../../client/workspace/workspace-tree-rows.ts";

export function useWorkbench(cwd: string, enabled: boolean, running: boolean, query: Query<WorkspaceQuery>) {
	const scope = useMemo(() => new WorkspaceState(cwd, query), [cwd, query]);
	const state = useSyncExternalStore(scope.subscribe, scope.read);
	const openFile = useCallback((path: string) => scope.openFile(path), [scope]);
	const refresh = useCallback(() => {
		if (enabled) scope.refresh();
	}, [scope, enabled]);
	useEffect(() => () => scope.cancel(), [scope, enabled]);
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
	return useMemo(() => ({
		...state, canRead: enabled, refresh, openFile: enabled ? openFile : undefined, closePreview, toggleDirectory,
		collapseAll: () => scope.update({ expanded: new Set() }),
	}), [state, scope, enabled, refresh, openFile, closePreview, toggleDirectory]);
}
export type WorkbenchView = ReturnType<typeof useWorkbench>;

type PaneMode = "collapsed" | "sessions" | "files";

export function useFilePane(cwd: string) {
	const [state, set] = useState<{ cwd: string; mode: PaneMode; onlyChanges: boolean }>({ cwd, mode: "sessions", onlyChanges: false });
	if (state.cwd !== cwd) set({ cwd, mode: "sessions", onlyChanges: false });
	const filesOpen = state.mode !== "collapsed";
	return {
		filesOpen, onlyChanges: state.onlyChanges, pane: state.mode === "files" ? "files" : "sessions",
		showSessions: () => set({ ...state, mode: filesOpen ? "sessions" : "collapsed" }),
		showFiles: () => set({ ...state, mode: "files" }),
		toggleFiles: () => set({ ...state, mode: filesOpen ? "collapsed" : "files" }),
		toggleChanges: () => set({ cwd, mode: "files", onlyChanges: !state.onlyChanges }),
	};
}
