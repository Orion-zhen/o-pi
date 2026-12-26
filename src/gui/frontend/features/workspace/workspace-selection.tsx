import { useEffect, useRef, useState, type ComponentProps, type ReactNode, type Ref } from "react";
import { resize } from "motion";
import { AnimatePresence, motion } from "motion/react";
import { ChevronsRightLeftOffset, FolderOpen, Search } from "lucide-react";
import type { GlobalQuery, Query } from "../../../../protocol/queries.ts";
import type { WorkspaceInfo } from "../../../../protocol/session-snapshot.ts";
import type { RemoteProtocol } from "../../../../harness/workspace/remote/connections/registry.ts";
import { isRemoteLocation } from "../../../../harness/workspace/remote/connections/target.ts";
import type { GlobalSend } from "@/connection/connection.ts";
import type { DirectoryPicker } from "@/connection/directory.ts";
import { useOperation } from "@/connection/use-operation.ts";
import type { SessionReadState } from "@/features/sessions/use-session-activity.ts";
import { Button } from "@/ui/controls/button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { TransitionPanel } from "@/ui/motion/transition-panel.tsx";
import { Fade } from "@/ui/motion/animated.tsx";
import { dismiss, fade, panelSlide, settle } from "@/ui/motion/transitions.ts";
import { Popover, PopoverContent } from "@/ui/floating/popover.tsx";
import { SearchInput } from "@/ui/controls/search-input.tsx";
import { ToggleGroup, ToggleGroupItem } from "@/ui/controls/toggle-group.tsx";
import { DirectoryBrowser } from "./directory-browser.tsx";
import { RemoteWorkspaceForm } from "./remote-workspace-form.tsx";
import { WorkspaceOptionsList } from "./workspace-options-list.tsx";
import "./workspace-picker.css";

export interface WorkspaceSelectionView {
	cwd: string;
	workspaceRoot: string;
	directoryPicker: DirectoryPicker | undefined;
	activity: SessionReadState[];
	workspaces: WorkspaceInfo[];
	remoteProtocols: RemoteProtocol[];
	globalSend: GlobalSend;
	connected: boolean;
	globalQuery: Query<GlobalQuery>;
}

export type WorkspaceSelectionMode = "closed" | "list" | "browser";

function MenuSize({ children }: { children: ReactNode }) {
	const content = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState<{ width: number; height: number }>();
	useEffect(() => {
		if (content.current) return resize(content.current, (_, { width, height }) => setSize({ width, height }));
	}, []);
	return <motion.div className="overflow-clip" initial={false} animate={size ?? { width: "auto", height: "auto" }} transition={settle}>
		<div ref={content} className="workspace-options-content">{children}</div>
	</motion.div>;
}

export function WorkspaceSelection({ gui, mode, onModeChange, purpose, select, children, onCloseAutoFocus }: {
	gui: WorkspaceSelectionView;
	mode: WorkspaceSelectionMode;
	onModeChange: (mode: WorkspaceSelectionMode) => void;
	purpose: "navigate" | "restore";
	select: (directory: string) => Promise<void>;
	children: (disabled: boolean) => ReactNode;
	onCloseAutoFocus?: ComponentProps<typeof PopoverContent>["onCloseAutoFocus"];
}) {
	const search = useRef<HTMLInputElement>(null);
	const open = mode === "list";
	const selection = useOperation(async (choice: string | DirectoryPicker) => {
		const directory = typeof choice === "string" ? choice : await choice.chooseDirectory();
		if (directory === null) return false;
		await select(directory);
		return true;
	}, (selected) => { if (selected) onModeChange("closed"); });
	const removal = useOperation((path: string) => gui.globalSend({ action: "removeWorkspace", path }));
	const disabled = selection.pending || removal.pending || !gui.connected;
	return <>
		<Popover open={open} onOpenChange={value => onModeChange(value ? "list" : "closed")}>
			{children(disabled)}
			<PopoverContent className="workspace-options p-0" inert={!open} onCloseAutoFocus={onCloseAutoFocus}
				onOpenAutoFocus={event => {
					if (purpose === "restore") { event.preventDefault(); search.current?.focus(); }
				}}>
				<MenuSize>
					<WorkspaceMenu gui={gui} restore={purpose === "restore"} search={search} disabled={disabled} pending={selection.pending}
						select={selection.run} remove={removal.run} reset={selection.reset}
						browse={() => gui.directoryPicker ? selection.run(gui.directoryPicker) : onModeChange("browser")} />
					<Feedback compact message={selection.error || removal.error} tone="error" />
				</MenuSize>
			</PopoverContent>
		</Popover>
		<AnimatePresence>
		{mode === "browser" && <DirectoryBrowser gui={gui} initial={isRemoteLocation(gui.cwd) || gui.workspaces.some((workspace) => workspace.path === gui.cwd && workspace.exists === false) ? "." : gui.cwd}
			selection={selection} close={() => onModeChange("closed")} />}
		</AnimatePresence>
	</>;
}

const MenuButton = motion.create(Button);

function WorkspaceMenu({ gui, restore, search, disabled, pending, select, remove, reset, browse }: {
	gui: WorkspaceSelectionView; restore: boolean; search: Ref<HTMLInputElement>; disabled: boolean; pending: boolean;
	select(path: string): void; remove(path: string): void; reset(): void; browse(): void;
}) {
	const [page, setPage] = useState<"local" | "remote">(() => isRemoteLocation(gui.cwd) ? "remote" : "local");
	const [filter, setFilter] = useState("");
	const [protocol, setProtocol] = useState<RemoteProtocol>();
	const addButton = useRef<HTMLButtonElement>(null);
	const firstProtocol = gui.remoteProtocols[0];
	return <div className="workspace-menu-pages"><motion.div className="workspace-menu-list" inert={!!protocol} aria-hidden={!!protocol} initial={false}
		animate={protocol ? panelSlide.before : panelSlide.center}
		transition={protocol ? dismiss : fade.transition}>
		<ToggleGroup animated type="single" size="sm" value={page} aria-label="工作区位置" disabled={disabled}
			onValueChange={value => { if (value === "local" || value === "remote") { setPage(value); setFilter(""); reset(); } }}>
			<ToggleGroupItem value="local">本机</ToggleGroupItem><ToggleGroupItem value="remote">远程</ToggleGroupItem>
		</ToggleGroup>
		<TransitionPanel activeIndex={page === "local" ? 0 : 1}>
			<SearchInput ref={search} icon={Search} aria-label="筛选工作区" placeholder="筛选工作区" value={filter} onValueChange={setFilter} />
			<WorkspaceOptionsList cwd={gui.cwd} workspaces={gui.workspaces} activity={gui.activity} rootLabel={gui.directoryPicker?.rootLabel}
				filter={filter} remote={page === "remote"} restore={restore} disabled={disabled} select={select} remove={remove} />
			{page === "local" ? <MenuButton layout="position" transition={settle} variant="outline" disabled={disabled} onClick={browse}><FolderOpen />打开文件夹</MenuButton>
				: firstProtocol && <MenuButton layout="position" transition={settle} ref={addButton} variant="outline" disabled={disabled}
					onClick={() => { reset(); setProtocol(firstProtocol); }}><ChevronsRightLeftOffset />连接远程工作区</MenuButton>}
		</TransitionPanel>
	</motion.div><AnimatePresence initial={false}>{protocol &&
		<Fade key="connect" className="grid gap-3" initial={panelSlide.after} animate={panelSlide.center} exit={{ ...panelSlide.after, transition: dismiss }}>
			<RemoteWorkspaceForm protocol={protocol} protocols={gui.remoteProtocols} disabled={disabled} pending={pending}
				change={value => { reset(); setProtocol(value); }} connect={select} back={() => {
					reset(); setProtocol(undefined);
					requestAnimationFrame(() => addButton.current?.focus({ preventScroll: true }));
				}} />
		</Fade>}</AnimatePresence></div>;
}
