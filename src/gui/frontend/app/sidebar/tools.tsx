import { useCallback, useState } from "react";
import { Toolbar } from "radix-ui";
import { resize } from "motion";
import { Cpu, KeyRound, RefreshCw, Settings } from "lucide-react";
import { Ellipsis, Gauge, LoaderCircle } from "lucide";
import { MorphIcon } from "morphicons/react";
import { Button } from "@/ui/controls/button.tsx";
import { ToolbarIconButton } from "@/ui/controls/icon-button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/ui/floating/dropdown-menu.tsx";
import type { Navigation } from "../use-gui.ts";

const gaps = { icon: "gap-1", "icon-sm": "gap-0.5" };
const queryingUsage = "正在查询用量…";

function useToolLayout(count: number, vertical: boolean) {
	const [capacity, setCapacity] = useState<number | "regular">("regular");
	const measure = useCallback((row: HTMLDivElement | null) => {
		if (!row) return;
		const [regular, small] = row.children;
		if (!regular || !small) return;
		const update = () => {
			const width = row.getBoundingClientRect().width;
			const slots = (button: Element) => {
				const gap = parseFloat(getComputedStyle(button).columnGap);
				return Math.floor((width + gap) / (button.getBoundingClientRect().width + gap));
			};
			setCapacity(slots(regular) >= count ? "regular" : Math.min(count, slots(small)));
		};
		update();
		return resize(row, update);
	}, [count]);
	const size: keyof typeof gaps = vertical || capacity === "regular" ? "icon" : "icon-sm";
	const visible = !vertical && typeof capacity === "number" && capacity < count ? Math.max(0, capacity - 1) : count;
	return { measure, size, visible };
}

export function SidebarTools({ gui, vertical, mobile, close }: {
	gui: Pick<Navigation, "connected" | "canSubmit" | "canChangeSession" | "usageLoading" | "openUsage" | "setPanel" | "sessionAction" | "setError">;
	vertical: boolean; mobile: boolean; close: () => void;
}) {
	const usageIcon = (idle: typeof Gauge) => <MorphIcon icon={gui.usageLoading ? LoaderCircle : idle} spring="smooth" size="1em" className={gui.usageLoading ? "animate-spin" : undefined} />;
	const actions = [
		{ label: "设置", icon: <Settings />, disabled: !gui.connected, run: () => gui.setPanel({ kind: "settings" }) },
		{ label: "认证", icon: <KeyRound />, disabled: !gui.canSubmit, run: () => gui.setPanel({ kind: "auth" }) },
		{ label: "模型", icon: <Cpu />, disabled: !gui.canSubmit, run: () => gui.setPanel({ kind: "model" }) },
		{ label: "用量情况", icon: usageIcon(Gauge), disabled: !gui.canSubmit, busy: gui.usageLoading, run: () => gui.openUsage(mobile) },
		{ label: "重载资源", icon: <RefreshCw />, disabled: !gui.canChangeSession, run: () => void gui.sessionAction?.({ action: "reload" }).catch(gui.setError) },
	];
	const { measure, size, visible } = useToolLayout(actions.length, vertical);
	const run = (action: typeof actions[number]) => { close(); action.run(); };
	return <>
		{!vertical && <div ref={measure} className="sidebar-tool-sizes" aria-hidden="true">
			{(["icon", "icon-sm"] as const).map(size => <Button asChild key={size} size={size} className={gaps[size]}><span><Settings /></span></Button>)}
		</div>}
		<Toolbar.Root className={`sidebar-tools ${gaps[size]}`} orientation={vertical ? "vertical" : "horizontal"} aria-label="侧栏工具">
			{actions.slice(0, visible).map(action => <ToolbarIconButton key={action.label} size={size} label={action.label}
				tooltip={action.busy ? queryingUsage : action.label} disabled={action.disabled && !action.busy}
				aria-disabled={action.disabled || action.busy} aria-busy={action.busy} onClick={() => run(action)}>
				{action.icon}
			</ToolbarIconButton>)}
			{visible < actions.length && <DropdownMenu>
				<DropdownMenuTrigger asChild><ToolbarIconButton label="更多侧栏工具" size={size} aria-busy={gui.usageLoading}
					tooltip={gui.usageLoading ? queryingUsage : "更多侧栏工具"}>{usageIcon(Ellipsis)}</ToolbarIconButton></DropdownMenuTrigger>
				<DropdownMenuContent side="top" align="end">
					{actions.slice(visible).map(action => <DropdownMenuItem key={action.label} disabled={action.disabled || action.busy}
						onSelect={() => run(action)}>{action.icon}{action.busy ? queryingUsage : action.label}</DropdownMenuItem>)}
				</DropdownMenuContent>
			</DropdownMenu>}
		</Toolbar.Root>
	</>;
}
