import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Plus, Search, Trash2 } from "lucide-react";
import { motion } from "motion/react";
import type { GlobalQuery, Query } from "../../../shared/protocol/queries.ts";
import type { ConfigCommand } from "@/connection/connection.ts";
import { ConfigDocument } from "@/forms/config-document.tsx";
import { useSettingsDraft, useSettingsState } from "@/forms/drafts.tsx";
import { useConfigDraft } from "@/forms/use-config-draft.ts";
import { Button } from "@/ui/button.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { Input } from "@/ui/input.tsx";
import { settle } from "@/ui/motion/transitions.ts";
import { SearchInput } from "@/ui/search-input.tsx";
import { addSshField, addSshHost, readSshDraft, removeSshHost, sshHostMove, updateSshHost, writeSshDraft, type SshDirective, type SshHost } from "./ssh-draft.ts";
import { SshField, SshFieldPicker } from "./ssh-fields.tsx";
import "./ssh-settings.css";

const filename = "~/.ssh/config";

export function SshSettings({ query, send, disabled }: { query: Query<GlobalQuery>; send: ConfigCommand; disabled: boolean }) {
	const load = useCallback(async () => ({ content: await query({ query: "sshConfig" }) }), [query]);
	return <ConfigDocument title={filename} load={load}>
		{(document) => <SshEditor initial={document} send={send} disabled={disabled} />}
	</ConfigDocument>;
}

function SshEditor({ initial, send, disabled }: { initial: { content: string }; send: ConfigCommand; disabled: boolean }) {
	const editor = useConfigDraft(initial, readSshDraft);
	const { draft, document } = editor;
	const { saving } = useSettingsState();
	const blocked = disabled || saving;
	const [search, setSearch] = useState("");
	const [open, setOpen] = useState<number | null>(null);
	const focus = useRef<number | null>(null);
	const root = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (focus.current === null) return;
		root.current?.querySelector<HTMLElement>(`[data-ssh-focus="${focus.current}"]`)?.focus();
		focus.current = null;
	}, [draft]);
	const content = useMemo(() => writeSshDraft(draft), [draft]);
	useSettingsDraft("ssh", {
		title: "SSH 配置", blocked: disabled,
		plan: content === document.content ? { state: "clean" } : {
			state: "ready", save: () => editor.save(content, async ({ content: original }, content) => {
				await send({ action: "saveSshConfig", original, content });
				return { content };
			}),
		},
		discard: () => { editor.discard(); setOpen(null); },
	});
	const filter = search.trim().toLowerCase();
	const visible = draft.sections.flatMap((host, index) => {
		if (host.kind !== "host") return [];
		const hostname = host.lines.find((line): line is SshDirective => line.kind === "directive" && line.key.toLowerCase() === "hostname")?.value;
		return !filter || host.id === open || host.pattern.toLowerCase().includes(filter) || hostname?.toLowerCase().includes(filter) ? [{ host, index, hostname }] : [];
	});
	const addHost = () => {
		focus.current = draft.nextId;
		editor.change(addSshHost);
		setSearch(""); setOpen(draft.nextId);
	};
	const editHost = (id: number, change: (host: SshHost) => SshHost) => editor.change((value) => updateSshHost(value, id, change));
	return <div className="ssh-settings" ref={root}>
		<code className="ssh-path">{filename}</code>
		<div className="ssh-toolbar">
			<SearchInput icon={Search} autoComplete="off" aria-label="搜索主机" placeholder="搜索主机…" value={search} onValueChange={(value) => { setSearch(value); setOpen(null); }} />
			<Button variant="outline" disabled={blocked} onClick={addHost}><Plus />添加主机</Button>
		</div>
		{filter && !visible.length && <p className="ssh-empty" role="status">无匹配主机</p>}
		<div className="ssh-hosts">
			{visible.map(({ host, index, hostname }) => {
				const { id } = host;
				const name = host.pattern || "新主机";
				const move = (direction: -1 | 1) => {
					const apply = !blocked && !filter ? sshHostMove(draft, host, index, direction) : undefined;
					return apply && (() => editor.change(apply()));
				};
				const up = move(-1);
				const down = move(1);
				return <Collapsible key={id} asChild open={open === id} onOpenChange={(expanded) => setOpen(expanded ? id : null)}><motion.div
					className="ssh-host" layout="position" layoutDependency={index} transition={settle}>
					<div className="ssh-host-heading">
						<CollapsibleTrigger asChild><button type="button" className="disclosure-trigger ssh-host-summary" aria-label={`${open === id ? "收起" : "展开"} ${name}`}>
							<ChevronRight className="disclosure-chevron" aria-hidden="true" />
							<strong>{name}</strong>{hostname && <code title={hostname}>{hostname}</code>}
						</button></CollapsibleTrigger>
						<IconButton label={`上移 ${name}`} tooltip="上移" size="icon-sm" disabled={!up} onClick={up}><ArrowUp /></IconButton>
						<IconButton label={`下移 ${name}`} tooltip="下移" size="icon-sm" disabled={!down} onClick={down}><ArrowDown /></IconButton>
						<IconButton label={`删除主机 ${name}`} tooltip="删除主机" size="icon-sm" className="text-destructive hover:text-destructive" disabled={blocked} onClick={() => {
							editor.change((value) => removeSshHost(value, id));
							if (open === id) setOpen(null);
						}}><Trash2 /></IconButton>
					</div>
					<CollapsibleContent lazy>
						<SshHostFields host={host} disabled={blocked}
							change={(change) => editHost(id, change)} add={(key) => {
								focus.current = draft.nextId;
								editor.change((value) => addSshField(value, id, key));
							}} />
					</CollapsibleContent>
				</motion.div></Collapsible>;
			})}
		</div>
	</div>;
}

function SshHostFields({ host, disabled, change, add }: {
	host: SshHost; disabled: boolean; change: (apply: (host: SshHost) => SshHost) => void;
	add: (key: string) => void;
}) {
	const id = useId();
	return <div className="ssh-host-fields">
		<div className="ssh-field ssh-host-pattern">
			<label htmlFor={id}><code>Host</code></label>
			<Input id={id} density="compact" disabled={disabled} autoComplete="off" spellCheck={false} value={host.pattern} data-ssh-focus={host.id}
				onChange={(event) => {
					const pattern = event.target.value;
					change((item) => ({ ...item, pattern }));
				}} />
		</div>
		{host.lines.map((field, index) => field.kind === "directive" && <SshField key={field.id} field={field} disabled={disabled}
			change={(next) => change((item) => ({ ...item, lines: item.lines.with(index, next) }))}
			remove={() => change((item) => ({ ...item, lines: item.lines.toSpliced(index, 1) }))} />)}
		<SshFieldPicker disabled={disabled} add={add} />
	</div>;
}
