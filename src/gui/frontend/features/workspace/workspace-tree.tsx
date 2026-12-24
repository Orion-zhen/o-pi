import { memo, useMemo, type ComponentProps, type KeyboardEvent } from "react";
import { ChevronRight } from "lucide-react";
import { Check, Copy } from "lucide";
import { MorphIcon } from "morphicons/react";
import { AnimatePresence, motion } from "motion/react";
import { fade, listDepth } from "@/ui/motion/transitions.ts";
import { ReferenceFileButton } from "./reference-file-button.tsx";
import { startupRow, useStartupLists, type StartupLists } from "@/ui/motion/startup-entrance.tsx";
import { FileIcon } from "@/ui/file-icon.tsx";
import { gitStatusLabels, indexWorkspaceGit } from "../../../../client/workspace/git.ts";
import type { GitChange, WorkspaceGit } from "../../../../protocol/workspace.ts";
import type { WorkbenchView } from "./use-workbench.ts";
import { workspaceTreeRows, type TreeRow } from "../../../../client/workspace/workspace-tree-rows.ts";
import { useNavigableRows } from "@/ui/use-navigable-rows.ts";
import { useRowActionMenu } from "@/ui/row-action-menu.tsx";
import { Hint } from "@/ui/tooltip.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { useClipboard } from "@/ui/use-clipboard.ts";
import { nativeFileEvents } from "./native-file.ts";

const changeKey = (change: GitChange) => change.path;
const rowKey = (row: TreeRow) => row.key;
const isEntry = (row: TreeRow) => row.kind === "entry";

type FileActions = { cwd: string; setError: (message: string) => void; openFile: (path: string) => void; referenceFile: (path: string) => boolean };

function FileRow({ lists, cwd, path, file, hasActions, setError, referenceFile, hint, children, ...button }: ComponentProps<"button"> & Omit<FileActions, "openFile"> & {
	lists: StartupLists | null; path: string; file: boolean; hasActions: boolean; hint: string;
}) {
	const menu = useRowActionMenu(hasActions);
	const clipboard = useClipboard();
	const copy = () => clipboard.copy(path);
	return <motion.div className="file-entry-row overlay-list-row" initial={false} animate={{ ...fade.animate, ...listDepth.visible }}
		transition={{ duration: 0 }} {...startupRow(lists, path)}>
		<Hint content={hint}><button type="button" {...button} aria-label={path} {...menu.trigger}
			{...(hasActions && nativeFileEvents(cwd, path, file, setError))}>{children}</button></Hint>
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
	const list = useNavigableRows(changes, changeKey, 32);
	const { lists, ...interaction } = useStartupLists("changes", true, list.rows.map(row => row.key), list.root);
	return <ul ref={list.containerRef} style={list.style} className="workspace-changes" aria-label="工作区变更" {...interaction}>
		{!changes.length && <li className="file-hint">没有文件变更</li>}
		<AnimatePresence initial={Boolean(lists)}>{list.rows.map(({ item: change, index, key }) => <li key={key} data-index={index} ref={list.windowed ? list.virtualizer.measureElement : undefined} style={list.rowStyle}>
			<FileRow lists={lists} {...actions} path={change.path} file hasActions={change.status !== "D"} hint={change.originalPath ? `${change.originalPath} -> ${change.path}` : change.path}
				{...list.entryProps(index)} className="file-row file-change-row" data-status={change.status} aria-pressed={selected === change.path}
				aria-description={gitStatusLabels[change.status]} disabled={!canRead} onClick={() => openFile(change.path)}>
				<span className="git-status" aria-hidden="true">{change.status}</span>
				<FileIcon name={change.path} kind="file" /><span className="file-name">{change.path}</span>
			</FileRow>
		</li>)}</AnimatePresence>
	</ul>;
});

export const WorkspaceTree = memo(function WorkspaceTree({ workbench, openFile, ...actions }: FileActions & { workbench: WorkbenchView }) {
	const git = workbench.git.state === "ready" ? workbench.git.value : null;
	const index = useMemo(() => indexWorkspaceGit(git), [git]);
	const rows = useMemo(() => workspaceTreeRows(workbench.directories, workbench.expanded, index), [workbench.directories, workbench.expanded, index]);
	const list = useNavigableRows(rows, rowKey, 32, 100, isEntry);
	const keys = list.rows.filter(({ item }) => item.kind === "entry").map(row => row.key);
	const { lists, ...interaction } = useStartupLists("files", workbench.directories[""]?.state === "ready", keys, list.root);
	return <ul ref={list.containerRef} style={list.style} className="workspace-tree" role="tree" aria-label="工作区文件" {...interaction}>
		<AnimatePresence initial={Boolean(lists)}>{list.rows.map(({ item: row, key, index }) => {
			const li = { role: "none", "data-index": index, ref: list.windowed ? list.virtualizer.measureElement : undefined, style: list.rowStyle };
			if (row.kind === "hint") return <li key={key} {...li}><div className="file-hint" role={row.error ? "alert" : undefined}>{row.message}</div></li>;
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
			return <li key={key} {...li}>
				<FileRow lists={lists} {...actions} path={entry.path} file={!directory} hasActions={!entry.virtual && change?.status !== "D"} hint={entry.path}
					role="treeitem" disabled={!workbench.canRead} aria-level={depth + 1} aria-posinset={row.position} aria-setsize={row.siblings} aria-expanded={directory ? open : undefined}
					aria-selected={workbench.preview?.path === entry.path} aria-description={state} className="file-row" data-ignored={ignored} data-status={change?.status}
					style={{ paddingInlineStart: `min(${0.25 + depth}em, 20%)` }} {...navigation} onKeyDown={keyDown} onClick={() => directory ? toggle() : openFile(entry.path)}>
					<ChevronRight className="file-chevron" data-directory={directory} data-open={open} aria-hidden="true" />
					<FileIcon name={entry.name} kind={entry.kind} open={open} /><span className="file-name">{entry.name}</span>
					{state && <span className="sr-only">{state}</span>}
					{change && <span className="git-status" aria-hidden="true">{change.status}</span>}
					{!change && descendants > 0 && <span className="git-descendants" aria-hidden="true">{descendants}</span>}
				</FileRow>
			</li>;
		})}</AnimatePresence>
	</ul>;
});
