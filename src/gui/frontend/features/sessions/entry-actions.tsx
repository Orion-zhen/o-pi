import { useContext, useState, type ReactNode } from "react";
import { ArrowRight, Check, GitBranch, ListCollapse, Tag, X } from "lucide-react";
import { Check as CheckIcon, Copy } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { GuiEntry } from "../../../shared/messages/types.ts";
import type { Send } from "@/connection/connection.ts";
import { useOperation } from "@/connection/use-operation.ts";
import { NotificationErrorContext } from "@/ui/notifications.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { Button } from "@/ui/button.tsx";
import { Checkbox } from "@/ui/checkbox.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover.tsx";
import { Textarea } from "@/ui/textarea.tsx";
import { Input } from "@/ui/input.tsx";
import { useClipboard } from "@/ui/use-clipboard.ts";
import { messageContent, type EntryMessage } from "./tree.ts";
import "./entry-actions.css";

function BranchSummary({ entryId, send }: { entryId: string; send: Send }) {
	const [open, setOpen] = useState(false);
	const [instructions, setInstructions] = useState("");
	const [replace, setReplace] = useState(false);
	const notifyError = useContext(NotificationErrorContext);
	const customInstructions = instructions.trim();
	return <Popover open={open} onOpenChange={value => {
		setOpen(value);
		if (value) { setInstructions(""); setReplace(false); }
	}}>
		<PopoverTrigger asChild><IconButton label="总结后切换" size="icon-xs"><ListCollapse /></IconButton></PopoverTrigger>
		<PopoverContent align="end" aria-label="分支总结" className="w-80">
			<form className="grid gap-3 text-sm" onSubmit={event => {
				event.preventDefault();
				setOpen(false);
				void send({ action: "navigate", entryId, summarize: true,
					...(customInstructions && { customInstructions, replaceInstructions: replace }),
				}).catch(notifyError);
			}}>
				<label className="grid gap-2">总结要求
					<Textarea rows={3} className="max-h-48" value={instructions} placeholder="留空使用默认总结指令" onChange={event => setInstructions(event.target.value)} />
				</label>
				<label className="flex items-center gap-2"><Checkbox checked={replace} onCheckedChange={value => setReplace(value === true)} />替换默认总结指令</label>
				<div className="flex flex-wrap justify-end gap-2">
					<Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>取消</Button>
					<Button type="submit" size="sm" disabled={replace && !customInstructions}>{customInstructions ? "自定义总结后切换" : "总结后切换"}</Button>
				</div>
			</form>
		</PopoverContent>
	</Popover>;
}

export function EntryActions({ entry, message, send, children }: { entry: GuiEntry; message: EntryMessage; send: Send; children?: ReactNode }) {
	const notifyError = useContext(NotificationErrorContext);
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
	return <>
		{children}
		<div className="entry-actions">
			<IconButton label={clipboard.status === "error" ? "复制失败，重试" : clipboard.status === "copied" ? "已复制" : "复制"} size="icon-xs" onClick={() => {
				const value = messageContent(message);
				const text = typeof value === "string" ? value : value.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n\n");
				void clipboard.copy(text);
			}}><MorphIcon icon={clipboard.status === "copied" ? CheckIcon : Copy} spring="smooth" size="1em" /></IconButton>
			<IconButton label="切换到此处" size="icon-xs" onClick={() => void send({ action: "navigate", entryId: entry.id, summarize: false }).catch(notifyError)}><ArrowRight /></IconButton>
			<BranchSummary entryId={entry.id} send={send} />
			<IconButton label="创建分支" size="icon-xs" onClick={() => void send({ action: "fork", entryId: entry.id }).catch(notifyError)}><GitBranch /></IconButton>
			<IconButton label="编辑标签" size="icon-xs" onClick={() => reset(() => setLabel(entry.label ?? ""))}><Tag /></IconButton>
		</div>
	</>;
}
