import { memo, useCallback, useId, useRef, type CSSProperties } from "react";
import { ChevronRight, FileDiff, FoldVertical, GitBranch, Plus, RefreshCw, Search } from "lucide-react";
import { Toolbar } from "radix-ui";
import { AnimatePresence } from "motion/react";
import { Crossfade, Fade } from "@/ui/motion/animated.tsx";
import { AnimatedBackground } from "@/ui/motion/animated-background.tsx";
import type { SidebarView } from "./use-gui.ts";
import { SessionHistory } from "@/features/sessions/session-history.tsx";
import { WorkspaceChanges, WorkspaceTree } from "@/features/workspace/workspace-tree.tsx";
import { Hint } from "@/ui/tooltip.tsx";
import { ToolbarIconButton } from "@/ui/icon-button.tsx";
import { Button } from "@/ui/button.tsx";
import { SearchInput } from "@/ui/search-input.tsx";
import { ResizeHandle } from "@/ui/resize-handle.tsx";
import "@/features/workspace/workbench.css";

export const SidebarWorkbench = memo(function SidebarWorkbench({ gui, close }: { gui: SidebarView; close: () => void }) {
	const tabHighlight = useId();
	const ratio = gui.layout.values.files ?? 55;
	const sections = useRef<HTMLDivElement>(null);
	const { workbench } = gui;
	const { onlyChanges, setOnlyChanges, filesOpen, setFilesOpen, pane, setPane } = workbench;
	const showFiles = () => { setPane("files"); setFilesOpen(true); };
	const { sessionSearch } = gui;
	const git = !gui.workspaceMissing && workbench.git.state === "ready" ? workbench.git.value : null;
	const referenceFile = useCallback((path: string) => { close(); return gui.referenceFile(path); }, [close, gui.referenceFile]);
	const openFile = useCallback((path: string) => { gui.openFile(path); close(); }, [close, gui.openFile]);
	const blocked = !gui.connected;
	const proportions: CSSProperties & { "--session-share": string; "--file-share": string } = { "--session-share": `${ratio}fr`, "--file-share": `${100 - ratio}fr` };
	return <>
		<Toolbar.Root className="workbench-pane-tabs" aria-label="导航区域">
			{(["sessions", "files"] as const).map(value => <Toolbar.Button key={value} asChild>
				<Button variant="ghost" className="animated-background-target" aria-pressed={pane === value}
					onClick={value === "files" ? showFiles : () => setPane("sessions")}>
					<AnimatedBackground active={pane === value} layoutId={tabHighlight} />{value === "files" ? "文件" : "会话"}
				</Button>
			</Toolbar.Button>)}
		</Toolbar.Root>
		<div className="workbench-sections" ref={sections} data-files-open={filesOpen} data-pane={pane} style={proportions}>
			<div className="workbench-sessions">
				<div className="workbench-session-controls">
					<div className="session-search-controls">
						<div className="session-search"><Search aria-hidden="true" /><SearchInput data-focus-entry aria-label="搜索会话" placeholder="搜索标题和内容…" maxLength={256} value={sessionSearch.text} onValueChange={sessionSearch.setText} /></div>
						<Hint content="新建会话"><Button variant="outline" className="session-create" aria-label="新建会话" disabled={blocked || !gui.sessionAction}
							onClick={() => { void gui.sessionAction?.({ action: "new" }).catch(gui.setError); close(); }}>
							<Plus aria-hidden="true" /><span className="session-create-label">新建</span>
						</Button></Hint>
					</div>
				</div>
				<SessionHistory {...gui.history} close={close} search={sessionSearch.result} />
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
						onClick={() => { setFilesOpen(!filesOpen); setPane(filesOpen ? "sessions" : "files"); }}>
						<ChevronRight data-open={filesOpen} /><span>文件</span>
						{git && <Hint content={git.branch}><span className="git-branch">
							<GitBranch aria-hidden="true" /><span>{git.branch}</span>
						</span></Hint>}
					</Button></Toolbar.Button>
					{git && <ToolbarIconButton label="显示文件变更" size="icon-sm" className="file-changes-toggle" aria-pressed={onlyChanges}
						onClick={() => { setOnlyChanges(!onlyChanges); showFiles(); }}><FileDiff /><Crossfade value={String(git.changes.length)} /></ToolbarIconButton>}
					<ToolbarIconButton label="刷新文件" size="icon-sm" disabled={!gui.cwd || !gui.connected || gui.workspaceMissing} onClick={workbench.refresh}><RefreshCw /></ToolbarIconButton>
					<ToolbarIconButton label="折叠全部目录" size="icon-sm" disabled={gui.workspaceMissing || onlyChanges || !workbench.expanded.size} onClick={workbench.collapseAll}><FoldVertical /></ToolbarIconButton>
				</Toolbar.Root>
				<div className="workspace-files-content" inert={!filesOpen} aria-hidden={!filesOpen}>
					{!gui.workspaceMissing && workbench.git.state === "error" && <p className="file-hint" role="alert">Git: {workbench.git.message}</p>}
					<div className="workspace-files-scroll" data-list-scroll>
						<AnimatePresence initial={false} mode="wait"><Fade key={gui.workspaceMissing ? "unavailable" : onlyChanges ? "changes" : "tree"}>
						{gui.workspaceMissing ? <p className="file-hint" role="status">工作目录不可用</p> : !gui.cwd ? <p className="file-hint">请先选择工作区</p> : onlyChanges && git
							? <WorkspaceChanges cwd={gui.cwd} setError={gui.setError} git={git} selected={workbench.preview?.path} referenceFile={referenceFile} openFile={openFile} />
							: <WorkspaceTree cwd={gui.cwd} setError={gui.setError} workbench={workbench} referenceFile={referenceFile} openFile={openFile} />}
						</Fade></AnimatePresence>
					</div>
				</div>
			</section>
		</div>
	</>;
});
