import { SubagentTranscript } from "./subagent-transcript.tsx";
import { useId, useLayoutEffect, useRef, type Ref } from "react";
import { Tabs } from "radix-ui";
import { ChevronLeft } from "lucide-react";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { fade, settle } from "@/ui/motion/transitions.ts";
import { Fade } from "@/ui/motion/animated.tsx";
import { AnimatedBackground } from "@/ui/motion/animated-background.tsx";
import { TransitionPanel } from "@/ui/motion/transition-panel.tsx";
import { useSectionEntrance } from "@/ui/motion/startup-entrance.tsx";
import type { Navigation } from "../use-gui.ts";
import { WorkspaceFileLinks } from "../workspace-file-links.tsx";
import type { useInspector, InspectorTabId, SessionTab } from "./use-inspector.ts";
import type { SessionView } from "@/features/sessions/session-state.ts";
import { SessionTree } from "@/features/sessions/session-tree.tsx";
import { StatsReport } from "@/features/reports/stats-report.tsx";
import { TelemetryReport } from "@/features/reports/telemetry-report.tsx";
import { FilePreviewPanel } from "@/features/workspace/preview/file-preview.tsx";
import "@/features/reports/reports.css";
import "@/features/reports/inspector.css";
import "./inspector.css";

const tabs: { id: SessionTab; title: string }[] = [
	{ id: "tree", title: "会话树" }, { id: "stats", title: "会话统计" }, { id: "telemetry", title: "遥测" },
];

const collapsedLabel = { opacity: 0, clipPath: "inset(0 50%)" };

function InspectorTab({ ref, id, title, active, highlightId, disabled }: {
	ref?: Ref<HTMLButtonElement>;
	id: InspectorTabId;
	title: string;
	active: boolean;
	highlightId: string;
	disabled?: boolean;
}) {
	const present = useIsPresent();
	return <Tabs.Trigger asChild ref={ref} value={id} disabled={disabled || !present} aria-hidden={!present} className="animated-background-target">
		<motion.button layout transition={settle}>
			<AnimatedBackground active={active && present} layoutId={highlightId} />
			<motion.span className="inline-block" layout="position" initial={collapsedLabel} animate={{ opacity: 1, clipPath: "inset(0 0%)" }}
				exit={collapsedLabel} transition={{ ...fade.transition, layout: settle }}>{title}</motion.span>
		</motion.button>
	</Tabs.Trigger>;
}

function SessionContent({ tab, session, locate }: { tab: SessionTab; session: SessionView; locate: (entryId: string) => void }) {
	const loading = <p role="status">正在读取会话信息…</p>;
	if (tab === "tree") {
		const history = session.snapshot;
		if (!history) return loading;
		return <SessionTree entries={history.entries} leafId={history.leafId} send={session.state === "offline" ? undefined : session.send} locate={locate} />;
	}
	const report = tab === "stats" ? session.stats && <StatsReport value={session.stats} />
		: session.telemetry && <TelemetryReport value={session.telemetry} />;
	return <AnimatePresence initial={false} mode="popLayout">
		<Fade key={report ? "report" : "loading"}>{report ?? loading}</Fade>
	</AnimatePresence>;
}

export function SessionInspector({ session, inspector, workspace, locate }: {
	session: SessionView;
	inspector: ReturnType<typeof useInspector>;
	workspace: Pick<Navigation, "cwd" | "setError" | "referenceFile" | "openFile" | "workspaceQuery">;
	locate: (entryId: string) => void;
}) {
	const root = useRef<HTMLDivElement>(null);
	const { animation, interaction } = useSectionEntrance("right");
	const highlightId = useId();
	const { selectTab, sessionTab, content, preview, overlay } = inspector;
	const active = content.kind;
	const tabList = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const list = tabList.current;
		if (list && list.scrollWidth > list.clientWidth) list.querySelector('[data-state="active"]')?.scrollIntoView({ inline: "nearest", block: "nearest" });
	}, [active]);
	return <Tabs.Root asChild value={active} onValueChange={(value) => {
		if (value === "file" || value === "child") selectTab(value);
		else {
			const tab = tabs.find((tab) => tab.id === value);
			if (tab) selectTab(tab.id);
		}
	}}>
	<motion.div ref={root} className="session-tabs" {...animation} {...interaction}>
		<div className="session-sidebar-header">
			<AnimatePresence initial={false}>{overlay && <Fade className="flex">
				<IconButton label="收起会话信息" onClick={inspector.dismissOverlay}><ChevronLeft /></IconButton>
			</Fade>}</AnimatePresence>
			<Tabs.List ref={tabList} data-focus-entry aria-label="会话信息" className="session-tab-list">
				<AnimatePresence initial={false} mode="popLayout">
					{tabs.map(({ id, title }) => <InspectorTab key={id} id={id} title={title} active={active === id} highlightId={highlightId} disabled={session.state === "offline" && id !== "tree"} />)}
					{inspector.child && <InspectorTab key="child" id="child" title="子会话" active={active === "child"} highlightId={highlightId} />}
					{preview && <InspectorTab key="file" id="file" title="文件" active={active === "file"} highlightId={highlightId} />}
				</AnimatePresence>
			</Tabs.List>
		</div>
		<Tabs.Content value={sessionTab} forceMount asChild>
			<Fade layoutScroll initial={false} animate={{ opacity: active === sessionTab ? 1 : 0 }} className="session-tab-body" data-list-scroll data-active={active === sessionTab} inert={active !== sessionTab} aria-hidden={active !== sessionTab}>
			<TransitionPanel activeIndex={tabs.findIndex(({ id }) => id === sessionTab)}>
				<SessionContent tab={sessionTab} session={session} locate={locate} />
			</TransitionPanel>
			</Fade>
		</Tabs.Content>
		<AnimatePresence initial={false} mode="wait">
		{content.kind === "child" && inspector.open && <Tabs.Content key={content.child.id} value="child" forceMount asChild>
			<Fade className="session-tab-body child-tab" data-active="true">
				<SubagentTranscript runId={content.child.id} agent={content.child.agent} query={session.query} close={inspector.closeSubagent} />
			</Fade>
		</Tabs.Content>}
		</AnimatePresence>
		<AnimatePresence initial={false}>
		{preview && <Tabs.Content value="file" forceMount asChild>
			<Fade animate={{ opacity: active === "file" ? 1 : 0 }} data-active={active === "file"} inert={active !== "file"} aria-hidden={active !== "file"} className="session-tab-body" data-file="true">
			<AnimatePresence initial={false} mode="wait"><Fade key={preview.path} className="file-preview-frame">
			<WorkspaceFileLinks workspace={workspace} session={session} documentPath={preview.path}>
				<FilePreviewPanel cwd={workspace.cwd} setError={workspace.setError} preview={preview} referenceFile={workspace.referenceFile} close={() => {
					inspector.closeFile();
					if (overlay) return;
					requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>('[role="tab"][data-state="active"]')?.focus({ preventScroll: true }));
				}} />
			</WorkspaceFileLinks>
			</Fade></AnimatePresence>
			</Fade>
		</Tabs.Content>}
		</AnimatePresence>
	</motion.div>
	</Tabs.Root>;
}
