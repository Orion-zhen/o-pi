import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import type { GlobalSend } from "@/connection/connection.ts";
import type { SessionState } from "@/features/sessions/session-state.ts";
import type { WorkbenchView } from "@/features/workspace/use-workbench.ts";
import type { ReportKind } from "../../../../protocol/actions.ts";

export type SessionTab = "tree" | "stats" | "telemetry";
export type InspectorTabId = SessionTab | "file" | "child";
type Child = { id: string; agent: string; trigger: HTMLButtonElement; sessionId: string | null };
type InspectorContent =
	| { kind: SessionTab }
	| { kind: "child"; child: Child }
	| { kind: "file"; preview: NonNullable<WorkbenchView["preview"]> };

export function useInspector(session: SessionState | null, workbench: WorkbenchView, docked: boolean,
	connected: boolean, send: GlobalSend, setError: (error: unknown) => void) {
	const sessionId = session?.target.id ?? null;
	const [primary, setPrimary] = useState<SessionTab>("tree");
	const [extra, setExtra] = useState<"file" | "child">();
	const [run, setRun] = useState<Child>();
	const [pinned, setPinned] = useState(true);
	const [overlay, setOverlay] = useState(false);
	const open = overlay || (docked && pinned);
	const setOpen = useCallback((value: boolean) => {
		if (docked) setPinned(value);
		setOverlay(!docked && value);
	}, [docked]);
	const dismissOverlay = useCallback(() => setOverlay(false), []);
	useLayoutEffect(() => {
		setRun(undefined);
		setOverlay(false);
	}, [sessionId]);
	const selectTab = (tab: InspectorTabId) => {
		if (tab === "file" || tab === "child") return setExtra(tab);
		setPrimary(tab);
		setExtra(undefined);
	};
	const openSubagent = useCallback((id: string, agent: string, trigger: HTMLButtonElement) => {
		setRun({ id, agent, trigger, sessionId });
		setExtra("child");
		setOpen(true);
	}, [sessionId, setOpen]);
	const closeSubagent = () => {
		dismissOverlay();
		setRun(undefined);
		setExtra(undefined);
		requestAnimationFrame(() => run?.trigger.focus({ preventScroll: true }));
	};
	const readFile = workbench.openFile;
	const openFile = useCallback((path: string) => {
		if (!readFile) return;
		readFile(path);
		setExtra("file");
		setOpen(true);
	}, [readFile, setOpen]);
	const closeFile = () => {
		workbench.closePreview();
		setExtra(undefined);
		dismissOverlay();
	};

	// 切到临时标签时保留会话页和文件预览的挂载状态。
	const offline = session?.state === "offline";
	const sessionTab = offline ? "tree" : primary;
	const child = run?.sessionId === sessionId ? run : undefined;
	const preview = offline ? undefined : workbench.preview;
	const content: InspectorContent = extra === "child" && child ? { kind: "child", child }
		: extra === "file" && preview ? { kind: "file", preview } : { kind: sessionTab };
	const report: ReportKind | undefined = !open || session?.state !== "ready" ? undefined
		: content.kind === "stats" ? "sessionStats" : content.kind === "telemetry" ? "telemetry" : undefined;
	useEffect(() => {
		if (!connected) return;
		const observe = () => {
			void send(document.visibilityState === "visible"
				? { action: "observe", visible: true, ...(report && { report }) }
				: { action: "observe", visible: false }).catch(setError);
		};
		observe();
		document.addEventListener("visibilitychange", observe);
		return () => document.removeEventListener("visibilitychange", observe);
	}, [connected, send, report, setError]);
	return {
		content, sessionTab, selectTab, report, child, openSubagent, closeSubagent, preview, openFile, closeFile,
		open, setOpen, dismissOverlay, overlay: !docked && overlay,
	};
}
