import { useContext, useRef, useState } from "react";
import { AppWindow, BookOpen, Braces, BrainCog, Ellipsis, FolderInput, Import } from "lucide-react";
import type { SessionView } from "./session-state.ts";
import { download } from "@/ui/platform/download.ts";
import { NotificationErrorContext, type useNotifications } from "@/ui/feedback/notifications.tsx";
import { PopoverAnchor } from "@/ui/floating/popover.tsx";
import { WorkspaceSelection, type WorkspaceSelectionMode, type WorkspaceSelectionView } from "@/features/workspace/workspace-selection.tsx";
import { ToolbarIconButton } from "@/ui/controls/icon-button.tsx";
import {
	DropdownMenu, DropdownMenuContent, DropdownMenuItem,
	DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/ui/floating/dropdown-menu.tsx";

export function SessionActions({ workspace, canSubmit, canCopySession, session, openSystem, setPanel, notifications }: {
	workspace: WorkspaceSelectionView;
	canSubmit: boolean;
	canCopySession: boolean;
	session: SessionView;
	openSystem: () => Promise<void>;
	setPanel: (panel: { kind: "help" }) => void;
	notifications: Pick<ReturnType<typeof useNotifications>, "notify">;
}) {
	const { send, query, target } = session;
	const notifyError = useContext(NotificationErrorContext);
	async function exportSession(format: "jsonl" | "html") {
		if (!window.opi) return download(await query({ query: "export", format }));
		const name = await window.opi.exportSession(target.id, format);
		if (name) notifications.notify(`已导出 ${name}`, "success");
	}
	const nextAction = useRef<"help" | "restore" | undefined>(undefined);
	const trigger = useRef<HTMLButtonElement>(null);
	const upload = useRef<HTMLInputElement>(null);
	const [mode, setMode] = useState<WorkspaceSelectionMode>("closed");
	return <DropdownMenu>
		<input ref={upload} className="hidden" aria-label="导入会话文件" type="file" accept=".jsonl" onChange={(event) => {
			const file = event.target.files?.[0];
			event.target.value = "";
			if (file) void file.text().then((content) => send({ action: "import", content })).catch(notifyError);
		}} />
		<WorkspaceSelection gui={workspace} mode={mode} onModeChange={setMode} purpose="restore" select={async (directory) => {
			await send({ action: "restoreSession", path: directory });
			notifications.notify(`已复制到 ${directory}`, "info");
		}} onCloseAutoFocus={(event) => { event.preventDefault(); trigger.current?.focus(); }}>
			{(disabled) => <PopoverAnchor asChild><DropdownMenuTrigger asChild>
				<ToolbarIconButton ref={trigger} label="会话操作" disabled={disabled || !canSubmit}><Ellipsis /></ToolbarIconButton>
			</DropdownMenuTrigger></PopoverAnchor>}
		</WorkspaceSelection>
		<DropdownMenuContent align="end" onCloseAutoFocus={(event) => {
			const action = nextAction.current;
			nextAction.current = undefined;
			if (action === "restore") {
				event.preventDefault();
				setMode("list");
			} else if (action) setPanel({ kind: action });
		}}>
			<DropdownMenuLabel>当前会话</DropdownMenuLabel>
			<DropdownMenuItem onSelect={() => void openSystem().catch(notifyError)}>
				<BrainCog />系统提示词
			</DropdownMenuItem>
			<DropdownMenuItem onSelect={() => { nextAction.current = "help"; }}><BookOpen />命令帮助</DropdownMenuItem>
			<DropdownMenuSeparator />
			{canCopySession && <DropdownMenuItem onSelect={() => { nextAction.current = "restore"; }}><FolderInput />复制到别处</DropdownMenuItem>}
			<DropdownMenuItem disabled={!canSubmit} onSelect={() => upload.current?.click()}><Import />导入会话</DropdownMenuItem>
			<DropdownMenuItem onSelect={() => void exportSession("jsonl").catch(notifyError)}><Braces />导出 JSONL</DropdownMenuItem>
			<DropdownMenuItem onSelect={() => void exportSession("html").catch(notifyError)}><AppWindow />导出 HTML</DropdownMenuItem>
		</DropdownMenuContent>
	</DropdownMenu>;
}
