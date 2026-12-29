import { useContext, useState, type ReactNode } from "react";
import { ArrowRight, Check, Ellipsis, GitBranch, ListCollapse, Tag, X } from "lucide-react";
import { Check as CheckIcon, Copy } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { HistoryEntry } from "../../../../protocol/messages.ts";
import type { Send } from "@/connection/connection.ts";
import { useOperation } from "@/connection/use-operation.ts";
import { NotificationErrorContext } from "@/ui/feedback/notifications.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { Checkbox } from "@/ui/controls/checkbox.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/ui/floating/dropdown-menu.tsx";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/ui/floating/popover.tsx";
import { Input, Textarea } from "@/ui/controls/input.tsx";
import { useClipboard } from "@/ui/platform/use-clipboard.ts";
import { messageText, type EntryMessage } from "../../../../client/chat/session-tree.ts";
import "./entry-actions.css";

function BranchSummary({ entryId, send, close }: { entryId: string; send: Send; close: () => void }) {
	const [instructions, setInstructions] = useState("");
	const [replace, setReplace] = useState(false);
	const notifyError = useContext(NotificationErrorContext);
	const text = instructions.trim();
	return <form className="grid gap-3 text-sm" onSubmit={event => {
		event.preventDefault();
		close();
		void send({ action: "navigate", entryId,
			summary: text ? { kind: replace ? "replace" : "append", text } : { kind: "default" },
		}).catch(notifyError);
	}}>
		<label className="grid gap-2">总结要求
			<Textarea rows={3} className="max-h-48" value={instructions} placeholder="留空使用默认总结指令" onChange={event => setInstructions(event.target.value)} />
		</label>
		<label className="flex items-center gap-2"><Checkbox checked={replace} onCheckedChange={value => setReplace(value === true)} />替换默认总结指令</label>
		<div className="flex flex-wrap justify-end gap-2">
			<Button type="button" size="sm" variant="outline" onClick={close}>取消</Button>
			<Button type="submit" size="sm" disabled={replace && !text}>{text ? "自定义总结后切换" : "总结后切换"}</Button>
		</div>
	</form>;
}

export function EntryActions({ entry, message, send, children, menu }: { entry: HistoryEntry; message: EntryMessage; send: Send; children?: ReactNode; menu?: boolean }) {
	const notifyError = useContext(NotificationErrorContext);
	const [summary, setSummary] = useState(false);
	const [label, setLabel] = useState<string | null>(null);
	const { run: save, pending: saving, error, reset } = useOperation((label: string) => send({ action: "label", entryId: entry.id, label }), () => setLabel(null));
	const clipboard = useClipboard();
	if (label !== null) return <form className="entry-label-editor" onKeyDown={(event) => {
		if (event.key === "Escape") {
			event.stopPropagation();
			if (!saving) setLabel(null);
		}
	}} onSubmit={(event) => {
		event.preventDefault();
		save(label);
	}}>
		<Input autoFocus name="label" aria-label="分支标签" placeholder="添加分支标签" disabled={saving} value={label} onChange={(event) => setLabel(event.target.value)} />
		<IconButton label="保存标签" size="icon-xs" type="submit" disabled={saving}><Check /></IconButton>
		<IconButton label="取消编辑" size="icon-xs" disabled={saving} onClick={() => setLabel(null)}><X /></IconButton>
		<Feedback compact message={error} tone="error" />
	</form>;
	const action = (name: string, icon: ReactNode, run: () => void) => menu
		? <DropdownMenuItem onSelect={run}>{icon}{name}</DropdownMenuItem>
		: <IconButton label={name} size="icon-xs" onClick={run}>{icon}</IconButton>;
	const actions = <>
		{action(clipboard.status === "error" ? "复制失败，重试" : clipboard.status === "copied" ? "已复制" : "复制",
			<MorphIcon icon={clipboard.status === "copied" ? CheckIcon : Copy} spring="smooth" size="1em" />, () => void clipboard.copy(messageText(message, "copy")))}
		{action("切换到此处", <ArrowRight />, () => void send({ action: "navigate", entryId: entry.id, summary: { kind: "none" } }).catch(notifyError))}
		{menu ? action("总结后切换", <ListCollapse />, () => setSummary(true))
			: <PopoverTrigger asChild><IconButton label="总结后切换" size="icon-xs"><ListCollapse /></IconButton></PopoverTrigger>}
		{action("创建分支", <GitBranch />, () => void send({ action: "fork", entryId: entry.id }).catch(notifyError))}
		{action("编辑标签", <Tag />, () => reset(() => setLabel(entry.label ?? "")))}
	</>;
	return <>
		{children}
		<div className="entry-actions">
			<Popover open={summary} onOpenChange={setSummary}>
				{menu ? <DropdownMenu>
					<PopoverAnchor asChild><DropdownMenuTrigger asChild>
						<Button variant="ghost" size="icon-sm" aria-label="消息操作"><Ellipsis /></Button>
					</DropdownMenuTrigger></PopoverAnchor>
					<DropdownMenuContent align="end" onCloseAutoFocus={event => { if (summary) event.preventDefault(); }}>{actions}</DropdownMenuContent>
				</DropdownMenu> : actions}
				<PopoverContent align="end" aria-label="分支总结" className="w-80">
					<BranchSummary entryId={entry.id} send={send} close={() => setSummary(false)} />
				</PopoverContent>
			</Popover>
		</div>
	</>;
}
