import { useState } from "react";
import { ChevronLeft } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { connections, type ContainerCommand, type RemoteProtocol } from "../../../../harness/workspace/remote/connections/registry.ts";
import { formatRemoteLocation } from "../../../../harness/workspace/remote/connections/target.ts";
import { Button } from "@/ui/controls/button.tsx";
import { Input } from "@/ui/controls/input.tsx";
import { Crossfade, Fade } from "@/ui/motion/animated.tsx";
import { dismiss, settle } from "@/ui/motion/transitions.ts";
import { RadioOptions } from "@/ui/controls/radio-group.tsx";

const pickerCommands = ["docker", "podman"] as const satisfies readonly ContainerCommand[];

const nameLabels = {
	ssh: "主机名",
	wsl: "发行版名称",
	container: "容器名称或 ID",
};

export function RemoteWorkspaceForm({ protocol, protocols, disabled, pending, change, connect, back }: {
	protocol: RemoteProtocol; protocols: RemoteProtocol[]; disabled: boolean; pending: boolean;
	change(protocol: RemoteProtocol): void; connect(path: string): void; back(): void;
}) {
	const [name, setName] = useState("");
	const [command, setCommand] = useState<typeof pickerCommands[number]>(pickerCommands[0]);
	const [path, setPath] = useState("");
	const label = pending ? "正在连接…" : "连接";
	const authority = protocol === "container" ? `${command}@${name}` : name;
	return <>
		<header className="workspace-connect-header">
			<Button variant="ghost" size="sm" disabled={pending} onClick={back}><ChevronLeft />返回</Button>
			<h2>连接远程工作区</h2>
		</header>
		<div className="relative">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-sm">连接方式</span>
				<RadioOptions className="flex flex-wrap items-center gap-3" label="连接方式" value={protocol} disabled={disabled}
					options={protocols.map(value => ({ value, label: connections[value].label }))}
					change={next => { setName(""); change(next); }} />
			</div>
			<AnimatePresence mode="popLayout">{protocol === "container" && <Fade key="commands"
				className="flex flex-wrap items-center justify-between gap-2 pt-3" exit={{ opacity: 0, transition: dismiss }}>
				<span className="text-sm">容器命令</span>
				<RadioOptions className="flex flex-wrap items-center gap-3" label="容器命令" value={command} disabled={disabled}
					options={pickerCommands} change={setCommand} />
			</Fade>}</AnimatePresence>
		</div>
		<motion.form layout="position" layoutDependency={protocol} transition={settle} className="workspace-remote-form grid gap-2"
			onSubmit={event => { event.preventDefault(); connect(formatRemoteLocation({ protocol, authority, path })); }}>
			<label className="grid gap-1 text-sm"><Crossfade value={nameLabels[protocol]} />
				<Input autoFocus required disabled={disabled} value={name} onChange={event => setName(event.target.value)} />
			</label>
			<label className="grid gap-1 text-sm">远端路径
				<Input disabled={disabled} value={path} onChange={event => setPath(event.target.value)} />
			</label>
			<Button type="submit" className="justify-self-end" disabled={disabled || !connections[protocol].validAuthority(authority)}><Crossfade animateWidth value={label} /></Button>
		</motion.form>
	</>;
}
