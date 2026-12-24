import { useId, useRef, useState } from "react";
import { Minus, Plus, Search } from "lucide-react";
import { Button } from "@/ui/controls/button.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Input } from "@/ui/controls/input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/floating/popover.tsx";
import { usePickerNavigation } from "@/ui/lists/use-picker-navigation.ts";
import { SearchInput } from "@/ui/controls/search-input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/controls/select.tsx";
import type { SshDirective } from "./ssh-draft.ts";

const fieldNames = ["HostName", "User", "Port", "IdentityFile", "IdentitiesOnly", "ProxyJump", "ConnectTimeout", "ServerAliveInterval", "ServerAliveCountMax"];
const knownNames = new Set(fieldNames.map((key) => key.toLowerCase()));

export function SshFieldPicker({ disabled, add }: { disabled: boolean; add: (name: string) => void }) {
	const [open, setOpen] = useState(false);
	const [search, setSearch] = useState("");
	const picked = useRef(false);
	const navigation = usePickerNavigation(() => setOpen(false));
	const filter = search.trim().toLowerCase();
	const options = [...fieldNames.filter((key) => key.toLowerCase().includes(filter)), ""] satisfies [...string[], string];
	const select = (key: string) => { picked.current = true; setOpen(false); add(key); };
	return <Popover open={open} onOpenChange={(value) => { if (value) setSearch(""); setOpen(value); }}>
		<PopoverTrigger asChild><Button ref={navigation.trigger} variant="ghost" size="sm" disabled={disabled}><Plus />添加字段</Button></PopoverTrigger>
		<PopoverContent aria-label="添加字段" align="end" className="ssh-field-picker" onKeyDown={navigation.onKeyDown} onCloseAutoFocus={(event) => {
			if (picked.current) { event.preventDefault(); picked.current = false; }
		}}>
			<SearchInput ref={navigation.search} autoComplete="off" icon={Search} aria-label="搜索字段" placeholder="搜索字段…" value={search} onValueChange={setSearch}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing || event.key !== "Enter") return;
					event.preventDefault();
					select(options[0]);
				}} />
			<div ref={navigation.list} className="ssh-field-options picker-options">
				{options.map((name) => <Button variant="ghost" size="sm" key={name} tabIndex={-1} onClick={() => select(name)}>
					{name ? <code>{name}</code> : "自定义字段"}
				</Button>)}
			</div>
		</PopoverContent>
	</Popover>;
}

export function SshField({ field, disabled, change, remove }: {
	field: SshDirective; disabled: boolean; change: (field: SshDirective) => void; remove: () => void;
}) {
	const [custom] = useState(() => !knownNames.has(field.key.toLowerCase()));
	const id = useId();
	const key = field.key.toLowerCase();
	const name = field.key || "自定义字段";
	const changeValue = (value: string) => change({ ...field, value });
	const boolean = key === "identitiesonly" && /^(?:yes|no)?$/i.test(field.value);
	return <div className="ssh-field">
		{custom ? <Input density="compact" aria-label="指令名" autoComplete="off" spellCheck={false} value={field.key}
			data-ssh-focus={field.id} placeholder="指令名" disabled={disabled} onChange={(event) => change({ ...field, key: event.target.value })} />
			: <label htmlFor={id}><code>{name}</code></label>}
		{boolean ? <Select value={field.value.toLowerCase()} onValueChange={changeValue} disabled={disabled}>
			<SelectTrigger id={id} aria-label={name} density="compact" data-ssh-focus={custom ? undefined : field.id}>
				<SelectValue placeholder="—" />
			</SelectTrigger>
			<SelectContent><SelectItem value="yes">yes</SelectItem><SelectItem value="no">no</SelectItem></SelectContent>
		</Select> : <Input id={id} disabled={disabled} density="compact" aria-label={custom ? (field.key || "值") : undefined}
			inputMode={key === "port" || key === "serveralivecountmax" ? "numeric" : undefined}
			data-ssh-focus={custom ? undefined : field.id} autoComplete="off" spellCheck={false} value={field.value}
			onChange={(event) => changeValue(event.target.value)} />}
		<IconButton label={`删除 ${name}`} size="icon-sm" disabled={disabled} onClick={remove}><Minus /></IconButton>
	</div>;
}
