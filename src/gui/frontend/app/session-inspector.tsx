import { useId, useRef } from "react";
import { Tabs } from "radix-ui";
import { AnimatePresence, motion } from "motion/react";
import { Fade } from "@/ui/motion/animated.tsx";
import { AnimatedBackground } from "@/ui/motion/animated-background.tsx";
import { TransitionPanel } from "@/ui/motion/transition-panel.tsx";
import { useSectionEntrance } from "./welcome/startup-entrance.tsx";
import type { GuiSessionTab } from "../../shared/protocol/state.ts";
import type { SidebarView } from "./controls.ts";
import type { usePanels } from "./use-panels.ts";
import type { SessionView } from "@/features/sessions/session-state.ts";
import { SessionTree } from "@/features/sessions/session-tree.tsx";
import { StatsReport } from "@/features/reports/stats-report.tsx";
import { TelemetryReport } from "@/features/reports/telemetry-report.tsx";
import { FilePreviewPanel } from "@/features/workspace/preview/file-preview.tsx";
import "@/features/reports/reports.css";
import "./session-inspector.css";

const tabs: { id: GuiSessionTab; title: string }[] = [
	{ id: "tree", title: "会话树" }, { id: "stats", title: "会话统计" }, { id: "telemetry", title: "遥测" },
];

export function SessionInspector({ session, panels, workspace, locate }: {
	session: SessionView | null;
	panels: Pick<ReturnType<typeof usePanels>, "sessionTab" | "activeTab" | "selectTab">;
	workspace: Pick<SidebarView, "cwd" | "setError" | "workbench" | "referenceFile">;
	locate: (entryId: string) => void;
}) {
	const root = useRef<HTMLDivElement>(null);
	const { animation, interaction } = useSectionEntrance("right");
	const highlightId = useId();
	const { selectTab } = panels;
	const offline = session?.state === "offline";
	const history = session?.snapshot;
	const sessionTab = offline ? "tree" : panels.sessionTab;
	const { workbench } = workspace;
	const loading = <p role="status">正在读取会话信息…</p>;
	const active = offline ? "tree" : panels.activeTab === "file" && !workbench.preview ? sessionTab : panels.activeTab;
	return <Tabs.Root asChild value={active} onValueChange={(value) => {
		if (value === "file") selectTab(value);
		else {
			const tab = tabs.find((tab) => tab.id === value);
			if (tab) selectTab(tab.id);
		}
	}}>
	<motion.div ref={root} className="session-tabs" {...animation} {...interaction}>
		<div className="session-sidebar-header">
			<Tabs.List aria-label="会话信息" className="session-tab-list">
				{tabs.map(({ id, title }) => <Tabs.Trigger key={id} value={id} disabled={offline && id !== "tree"} className="animated-background-target">
					<AnimatedBackground active={active === id} layoutId={highlightId} />{title}
				</Tabs.Trigger>)}
				{!offline && workbench.preview && <Tabs.Trigger value="file" className="animated-background-target">
					<AnimatedBackground active={active === "file"} layoutId={highlightId} />文件
				</Tabs.Trigger>}
			</Tabs.List>
		</div>
		<Tabs.Content value={sessionTab} forceMount asChild>
			<Fade initial={false} animate={{ opacity: active === "file" ? 0 : 1 }} className="session-tab-body" data-list-scroll data-active={active !== "file"} inert={active === "file"} aria-hidden={active === "file"}>
			<TransitionPanel activeIndex={tabs.findIndex(({ id }) => id === sessionTab)}>
				{sessionTab === "tree" ? history ? <SessionTree entries={history.entries} leafId={history.leafId} send={offline ? undefined : session?.send} locate={locate} /> : loading
					: sessionTab === "stats" ? session?.stats ? <StatsReport value={session.stats} /> : loading
					: session?.telemetry ? <TelemetryReport value={session.telemetry} /> : loading}
			</TransitionPanel>
			</Fade>
		</Tabs.Content>
		<AnimatePresence initial={false}>
		{!offline && workbench.preview && <Tabs.Content value="file" forceMount asChild>
			<Fade animate={{ opacity: active === "file" ? 1 : 0 }} data-active={active === "file"} inert={active !== "file"} aria-hidden={active !== "file"} className="session-tab-body" data-file="true">
			<AnimatePresence initial={false} mode="wait"><Fade key={workbench.preview.path} className="file-preview-frame">
			<FilePreviewPanel cwd={workspace.cwd} setError={workspace.setError} preview={workbench.preview} referenceFile={workspace.referenceFile} close={() => {
				workbench.closePreview();
				selectTab(sessionTab);
				requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>('[role="tab"][data-state="active"]')?.focus({ preventScroll: true }));
			}} />
			</Fade></AnimatePresence>
			</Fade>
		</Tabs.Content>}
		</AnimatePresence>
	</motion.div>
	</Tabs.Root>;
}
