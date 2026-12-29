import { memo, useLayoutEffect, useMemo, useRef, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Check, Copy } from "lucide";
import { MorphIcon } from "morphicons/react";
import { AnimatePresence, motion } from "motion/react";
import { Crossfade, InlineFade, ListItem } from "@/ui/motion/animated.tsx";
import { dismiss, fade, listDepth } from "@/ui/motion/transitions.ts";
import { ReferenceFileButton } from "./reference-file-button.tsx";
import { startupRow, useStartupLists, type StartupLists } from "@/ui/motion/startup-entrance.tsx";
import { FileIcon } from "@/ui/icons/file-icon.tsx";
import { gitStatusLabels, indexWorkspaceGit } from "../../../../client/workspace/git.ts";
import type { GitChange, WorkspaceGit } from "../../../../protocol/workspace.ts";
import type { WorkbenchView } from "./use-workbench.ts";
import { workspaceTreeRows, type TreeRow } from "../../../../client/workspace/workspace-tree-rows.ts";
import { useNavigableRows } from "@/ui/lists/use-navigable-rows.ts";
import { useRowActionMenu } from "@/ui/lists/row-action-menu.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { useClipboard } from "@/ui/platform/use-clipboard.ts";
import { nativeFileEvents } from "./native-file.ts";

const changeKey = (change: GitChange) => change.path;
const rowKey = (row: TreeRow) => row.key;
const isEntry = (row: TreeRow) => row.kind === "entry";

type FileActions = { cwd: string; setError: (message: string) => void; openFile: (path: string) => void; referenceFile: (path: string) => boolean };

function FileList<T extends object>({ region, items, keyOf, ready, canFocus, children }: {
	region: "files" | "changes"; items: readonly T[]; keyOf: (item: T) => string; ready: boolean; canFocus?: (item: T) => boolean;
	children: (item: T, index: number, list: ReturnType<typeof useNavigableRows<T>>, startup: StartupLists | null) => ReactNode;
}) {
	const tree = region === "files";
	// 始终使用虚拟布局，展开目录时沿用已测量的行高。
	const list = useNavigableRows(items, keyOf, 32, 0, canFocus);
	const entries = list.rows.filter(({ item }) => !canFocus || canFocus(item)).map(row => row.key);
	const { lists: startup, ...interaction } = useStartupLists(region, ready, entries, list.root);
	// 用完整列表判断增删。虚拟列表首次测量前没有挂载行，此时保留上次的键。
	const keys = useMemo(() => new Set(items.map(keyOf)), [items, keyOf]);
	const previous = useRef(keys);
	useLayoutEffect(() => {
		if (list.rows.length || !keys.size) previous.current = keys;
	}, [keys, list.rows.length]);
	return <ul ref={list.containerRef} style={list.style} className={tree ? "workspace-tree" : "workspace-changes"}
		role={tree ? "tree" : undefined} aria-label={tree ? "工作区文件" : "工作区变更"} {...interaction}>
		<AnimatePresence initial={Boolean(startup)} custom={keys}>
			{!items.length && <ListItem key="" className="file-hint">没有文件变更</ListItem>}
			{list.rows.map(({ item, key, index }) => <ListItem key={key} role={tree ? "none" : undefined} data-index={index}
				ref={list.virtualizer.measureElement} style={{ ...list.rowStyle }} layoutDependency={items}
				initial={startup?.rows.has(key) || previous.current.has(key) ? false : fade.initial} exit="exit"
				variants={{ exit: (next: ReadonlySet<string>) => ({ opacity: 0, transition: next.has(key) ? { duration: 0 } : dismiss }) }}>
				{children(item, index, list, startup)}
			</ListItem>)}
		</AnimatePresence>
	</ul>;
}

function GitMarker({ change, descendants }: { change: GitChange | undefined; descendants?: number }) {
	const value = change?.status ?? (descendants ? String(descendants) : "");
	return <AnimatePresence initial={false}>{value && <InlineFade className={change ? "git-status" : "git-descendants"} aria-hidden="true">
		<Crossfade value={value} />
	</InlineFade>}</AnimatePresence>;
}

function FileRow({ startup, cwd, path, file, hasActions, setError, referenceFile, children, ...button }: ComponentProps<"button"> & Omit<FileActions, "openFile"> & {
	startup: StartupLists | null; path: string; file: boolean; hasActions: boolean;
}) {
	const menu = useRowActionMenu(hasActions);
	const clipboard = useClipboard();
	const copy = () => clipboard.copy(path);
	return <motion.div className="file-entry-row overlay-list-row" initial={false} animate={{ ...fade.animate, ...listDepth.visible }}
		transition={{ duration: 0 }} {...startupRow(startup, path)}>
		<button type="button" {...button} aria-label={path} {...menu.trigger}
			{...(hasActions && nativeFileEvents(cwd, path, file, setError))}>{children}</button>
		{hasActions && <div className="row-actions">
			<IconButton label={`${clipboard.status === "error" ? "复制失败，重试" : clipboard.status === "copied" ? "已复制路径" : "复制路径"} ${path}`} className="row-action-button" tabIndex={-1}
				tooltip={clipboard.status === "error" ? "重试复制" : clipboard.status === "copied" ? "已复制" : "复制路径"}
				onClick={event => { if (event.detail > 0) event.currentTarget.blur(); void copy(); }}>
				<MorphIcon icon={clipboard.status === "copied" ? Check : Copy} spring="smooth" size="1em" />
			</IconButton>
			<ReferenceFileButton path={path} referenceFile={referenceFile} placement="row" />
			{menu.render(`文件操作 ${path}`, [{ label: "复制路径", run: copy }, { label: "引用路径", run: () => referenceFile(path) }])}
		</div>}
	</motion.div>;
}

export const WorkspaceChanges = memo(function WorkspaceChanges({ git, selected, canRead, openFile, ...actions }: FileActions & {
	git: WorkspaceGit; selected: string | undefined; canRead: boolean;
}) {
	const changes = useMemo(() => [...git.changes].sort((a, b) => a.path.localeCompare(b.path)), [git]);
	return <FileList region="changes" items={changes} keyOf={changeKey} ready>
		{(change, index, list, startup) => <FileRow startup={startup} {...actions} path={change.path} file hasActions={change.status !== "D"}
			{...list.entryProps(index)} className="file-row file-change-row" data-status={change.status} aria-pressed={selected === change.path}
			aria-description={gitStatusLabels[change.status]} disabled={!canRead} onClick={() => openFile(change.path)}>
			<GitMarker change={change} />
			<FileIcon name={change.path} kind="file" /><span className="file-name">{change.path}</span>
		</FileRow>}
	</FileList>;
});

export const WorkspaceTree = memo(function WorkspaceTree({ workbench, openFile, ...actions }: FileActions & { workbench: WorkbenchView }) {
	const git = workbench.git.state === "ready" ? workbench.git.value : null;
	const index = useMemo(() => indexWorkspaceGit(git), [git]);
	const rows = useMemo(() => workspaceTreeRows(workbench.directories, workbench.expanded, index), [workbench.directories, workbench.expanded, index]);
	return <FileList region="files" items={rows} keyOf={rowKey} ready={workbench.directories[""]?.state === "ready"} canFocus={isEntry}>
		{(row, index, list, startup) => {
			if (row.kind === "hint") return <div className="file-hint" role={row.error ? "alert" : undefined}><Crossfade value={row.message} /></div>;
			const { entry, depth, state: { change, descendants, ignored } } = row;
			const open = workbench.expanded.has(entry.path);
			const directory = entry.kind === "directory";
			const toggle = () => workbench.toggleDirectory(entry);
			const state = change ? gitStatusLabels[change.status] : descendants ? `${descendants} 个文件变更` : ignored ? "Git 忽略项" : "";
			const navigation = list.entryProps(index);
			const keyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
				if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return navigation.onKeyDown(event);
				if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
				event.preventDefault();
				if (event.key === "ArrowRight") {
					if (!directory) return;
					if (!open) return toggle();
					const child = rows[index + 1];
					if (child?.kind === "entry" && child.depth === depth + 1) list.focus(index + 1);
				} else if (directory && open) toggle();
				else {
					const parent = rows.findLastIndex((item, i) => i < index && item.kind === "entry" && item.depth < depth);
					if (parent >= 0) list.focus(parent);
				}
			};
			return <FileRow startup={startup} {...actions} path={entry.path} file={!directory} hasActions={!entry.virtual && change?.status !== "D"}
				role="treeitem" disabled={!workbench.canRead} aria-level={depth + 1} aria-posinset={row.position} aria-setsize={row.siblings} aria-expanded={directory ? open : undefined}
				aria-selected={workbench.preview?.path === entry.path} aria-description={state} className="file-row" data-ignored={ignored} data-status={change?.status}
				style={{ paddingInlineStart: `min(${0.25 + depth}em, 20%)` }} {...navigation} onKeyDown={keyDown} onClick={() => directory ? toggle() : openFile(entry.path)}>
				<ChevronRight className="file-chevron" data-directory={directory} data-open={open} aria-hidden="true" />
				<FileIcon name={entry.name} kind={entry.kind} open={open} /><span className="file-name">{entry.name}</span>
				{state && <span className="sr-only">{state}</span>}
				<GitMarker change={change} descendants={descendants} />
			</FileRow>;
		}}
	</FileList>;
});
