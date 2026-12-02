import { useState } from "react";
import { ChevronLeft } from "lucide-react";
import { connections, type RemoteProtocol } from "../../../../harness/remote-workspaces/connections/registry.ts";
import { formatRemoteLocation } from "../../../../harness/remote-workspaces/connections/target.ts";
import { Button } from "@/ui/button.tsx";
import { Input } from "@/ui/input.tsx";
import { Crossfade } from "@/ui/motion/animated.tsx";
import { Label } from "@/ui/label.tsx";
import { RadioGroup, RadioGroupItem } from "@/ui/radio-group.tsx";

export function RemoteWorkspaceForm({ protocol, protocols, disabled, pending, change, connect, back }: {
	protocol: RemoteProtocol; protocols: RemoteProtocol[]; disabled: boolean; pending: boolean;
	change(protocol: RemoteProtocol): void; connect(path: string): void; back(): void;
}) {
	const [authority, setAuthority] = useState("");
	const [path, setPath] = useState("");
	const label = pending ? "正在连接…" : "连接";
	const authorityLabel = protocol === "wsl" ? "发行版名称" : "主机名";
	return <>
		<header className="workspace-connect-header">
			<Button variant="ghost" size="sm" disabled={pending} onClick={back}><ChevronLeft />返回</Button>
			<h2>连接远程工作区</h2>
		</header>
		{protocols.length > 1 && <div className="flex flex-wrap items-center justify-between gap-2">
			<span className="text-sm">连接方式</span>
			<RadioGroup className="flex flex-wrap items-center gap-3" orientation="horizontal" aria-label="连接方式" value={protocol} disabled={disabled} onValueChange={value => {
				const next = protocols.find(item => item === value);
				if (next && next !== protocol) { setAuthority(""); change(next); }
			}}>{protocols.map(item => <Label key={item} className="cursor-pointer font-normal"><RadioGroupItem value={item} />{item.toUpperCase()}</Label>)}</RadioGroup>
		</div>}
		<form className="workspace-remote-form grid gap-2" onSubmit={event => { event.preventDefault(); connect(formatRemoteLocation({ protocol, authority, path })); }}>
			<label className="grid gap-1 text-sm"><Crossfade value={authorityLabel}>{authorityLabel}</Crossfade>
				<Input autoFocus required disabled={disabled} placeholder={protocol === "wsl" ? "Ubuntu" : "devbox"} value={authority} onChange={event => setAuthority(event.target.value)} />
			</label>
			<label className="grid gap-1 text-sm">远端路径
				<Input disabled={disabled} placeholder="~/repo/o-pi" value={path} onChange={event => setPath(event.target.value)} />
			</label>
			<Button type="submit" className="justify-self-end" disabled={disabled || !connections[protocol].validAuthority(authority)}><Crossfade value={label}>{label}</Crossfade></Button>
		</form>
	</>;
}
