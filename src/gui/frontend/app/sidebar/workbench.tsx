import { useCallback, useId, useRef, useState, type CSSProperties } from "react";
import { ChevronRight, FileDiff, FoldVertical, GitBranch, Plus, RefreshCw, Search } from "lucide-react";
import { Toolbar } from "radix-ui";
import { AnimatePresence, motion } from "motion/react";
import { Crossfade, Fade, InlineFade, Reveal } from "@/ui/motion/animated.tsx";
import { AnimatedBackground } from "@/ui/motion/animated-background.tsx";
import { controlShift } from "@/ui/motion/transitions.ts";
import type { Navigation } from "../use-gui.ts";
import { SessionHistory, type SessionHistoryView } from "@/features/sessions/session-history.tsx";
import type { useFilePane } from "@/features/workspace/use-workbench.ts";
import { WorkspaceChanges, WorkspaceTree } from "@/features/workspace/workspace-tree.tsx";
import { Hint } from "@/ui/floating/tooltip.tsx";
import { ToolbarIconButton } from "@/ui/controls/icon-button.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { SearchInput } from "@/ui/controls/search-input.tsx";
import { ResizeHandle } from "@/ui/layout/resize-handle.tsx";
import "@/features/workspace/workbench.css";

export function SidebarWorkbench({ gui, close, history, files }: {
	gui: Pick<Navigation, "cwd" | "layout" | "workbench" | "workspaceMissing" | "referenceFile" | "openFile" | "connected" | "sessionAction" | "setError">;
	close: () => void; history: SessionHistoryView; files: ReturnType<typeof useFilePane>;
}) {
	const tabHighlight = useId();
	const [refreshRotation, setRefreshRotation] = useState(0);
	const ratio = gui.layout.values.files ?? 55;
	const sections = useRef<HTMLDivElement>(null);
	const { workbench } = gui;
	const { filesOpen, pane } = files;
	const git = !gui.workspaceMissing && workbench.git.state === "ready" ? workbench.git.value : null;
	const changes = files.onlyChanges && git;
	const referenceFile = useCallback((path: string) => { close(); return gui.referenceFile(path); }, [close, gui.referenceFile]);
	const openFile = useCallback((path: string) => { gui.openFile(path); close(); }, [close, gui.openFile]);
	const proportions: CSSProperties & { "--session-share": string; "--file-share": string } = { "--session-share": `${ratio}fr`, "--file-share": `${100 - ratio}fr` };
	return <>
		<Toolbar.Root className="workbench-pane-tabs" aria-label="导航区域">
			{(["sessions", "files"] as const).map(value => <Toolbar.Button key={value} asChild>
				<Button variant="ghost" className="animated-background-target" aria-pressed={pane === value}
					onClick={value === "files" ? files.showFiles : files.showSessions}>
					<AnimatedBackground active={pane === value} layoutId={tabHighlight} />{value === "files" ? "文件" : "会话"}
				</Button>
			</Toolbar.Button>)}
		</Toolbar.Root>
		<div className="workbench-sections" ref={sections} data-files-open={filesOpen} data-pane={pane} style={proportions}>
			<div className="workbench-sessions">
				<div className="workbench-session-controls">
					<div className="session-search-controls">
						<div className="session-search"><Search aria-hidden="true" /><SearchInput data-focus-entry aria-label="搜索会话" placeholder="搜索标题和内容…" maxLength={256} value={history.text} onValueChange={history.setText} /></div>
						<Hint content="新建会话"><Button variant="outline" className="session-create" aria-label="新建会话" disabled={!gui.connected || !gui.sessionAction}
							onClick={() => { void gui.sessionAction?.({ action: "new" }).catch(gui.setError); close(); }}>
							<Plus aria-hidden="true" /><span className="session-create-label">新建</span>
						</Button></Hint>
					</div>
				</div>
				<SessionHistory {...history.list} close={close} />
			</div>
			<ResizeHandle className="workbench-separator" label="调整会话与文件区域" axis="y" value={gui.layout.values.files}
				change={(value, persist) => gui.layout.set("files", value, persist)} measure={() => {
					const sessions = sections.current?.querySelector<HTMLElement>(".workbench-sessions");
					const files = sections.current?.querySelector<HTMLElement>(".workspace-files-content");
					const height = (sessions?.clientHeight ?? 0) + (files?.clientHeight ?? 0);
					const scale = height > 0 ? 100 / height : 0;
					const minimum = (area: HTMLElement | null | undefined) => {
						const list = area?.querySelector<HTMLElement>(".history-scroll, .workspace-files-scroll");
						if (!area || !list) return 0;
						const reserved = area.scrollHeight - list.clientHeight + parseFloat(getComputedStyle(list).minBlockSize);
						return Math.min(50, reserved * scale);
					};
					return { value: ratio, min: minimum(sessions), max: 100 - minimum(files), scale };
				}} />
			<section className="workspace-files" aria-label="项目文件" data-open={filesOpen}>
				<Toolbar.Root className="workspace-files-heading" aria-label="文件工具">
					<Toolbar.Button asChild><Button variant="ghost" className="files-toggle hover:bg-transparent active:bg-transparent" aria-label={filesOpen ? "收起文件区" : "展开文件区"} aria-expanded={filesOpen}
						onClick={files.toggleFiles}>
						<ChevronRight data-open={filesOpen} /><span>文件</span>
						<AnimatePresence initial={false}>{git && <Hint content={git.branch}><InlineFade className="git-branch">
							<GitBranch aria-hidden="true" /><Crossfade value={git.branch} />
						</InlineFade></Hint>}</AnimatePresence>
					</Button></Toolbar.Button>
					<AnimatePresence initial={false}>{git && <InlineFade className="inline-flex">
						<ToolbarIconButton label="显示文件变更" size="icon-sm" className="file-changes-toggle" aria-pressed={files.onlyChanges}
							onClick={files.toggleChanges}><FileDiff /><Crossfade value={String(git.changes.length)} animateWidth /></ToolbarIconButton>
					</InlineFade>}</AnimatePresence>
					<ToolbarIconButton label="刷新文件" size="icon-sm" disabled={!workbench.canRead}
						onClick={() => { setRefreshRotation(angle => angle + 360); workbench.refresh(); }}>
						<motion.span className="inline-flex" animate={{ rotate: refreshRotation }} transition={controlShift}><RefreshCw /></motion.span>
					</ToolbarIconButton>
					<ToolbarIconButton label="折叠全部目录" size="icon-sm" disabled={gui.workspaceMissing || !!changes || !workbench.expanded.size} onClick={workbench.collapseAll}><FoldVertical /></ToolbarIconButton>
				</Toolbar.Root>
				<div className="workspace-files-content" inert={!filesOpen} aria-hidden={!filesOpen}>
					<AnimatePresence initial={false}>{!gui.workspaceMissing && workbench.git.state === "error" && <Reveal>
						<p className="file-hint" role="alert"><Crossfade value={`Git: ${workbench.git.message}`} /></p>
					</Reveal>}</AnimatePresence>
					<motion.div layoutScroll className="workspace-files-scroll" data-list-scroll>
						<AnimatePresence initial={false} mode="wait"><Fade key={gui.workspaceMissing ? "unavailable" : changes ? "changes" : "tree"}>
						{gui.workspaceMissing ? <p className="file-hint" role="status">工作目录不可用</p> : !gui.cwd ? <p className="file-hint">请先选择工作区</p> : changes
							? <WorkspaceChanges cwd={gui.cwd} setError={gui.setError} canRead={workbench.canRead} git={changes} selected={workbench.preview?.path} referenceFile={referenceFile} openFile={openFile} />
							: <WorkspaceTree cwd={gui.cwd} setError={gui.setError} workbench={workbench} referenceFile={referenceFile} openFile={openFile} />}
						</Fade></AnimatePresence>
					</motion.div>
				</div>
			</section>
		</div>
	</>;
}
