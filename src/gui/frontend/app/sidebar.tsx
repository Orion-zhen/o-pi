import { Toolbar } from "radix-ui";
import { memo } from "react";
import { KeyRound, Plus, RefreshCw, Settings, Cpu } from "lucide-react";
import { Gauge, LoaderCircle, PanelLeftClose, PanelLeftOpen } from "lucide";
import { MorphIcon } from "morphicons/react";
import { motion } from "motion/react";
import type { SidebarView } from "./controls.ts";
import { SidebarWorkbench } from "./sidebar-workbench.tsx";
import { useSectionEntrance } from "./welcome/startup-entrance.tsx";
import { IconButton, ToolbarIconButton } from "@/ui/icon-button.tsx";
import { Button } from "@/ui/button.tsx";
import { WorkspacePicker } from "@/features/workspace/workspace-picker.tsx";
import { SheetClose, SheetContent, SheetTitle } from "@/ui/sheet.tsx";
import { Hint } from "@/ui/tooltip.tsx";

export const Sidebar = memo(function Sidebar({ gui, collapsed, toggle, close }: {
	gui: SidebarView; collapsed: boolean; toggle: () => void; close: () => void;
}) {
	const { animation, interaction } = useSectionEntrance("left");
	const open = (kind: "settings" | "auth" | "model") => { close(); gui.setPanel({ kind }); };
	const content = (compact: boolean, mobile: boolean, props?: typeof animation) => <>
		<motion.div className="sidebar-brand" data-focus-fallback {...props}>
			<span className="brand" aria-hidden={compact}><span className="app-logo" aria-hidden="true" /><span>opi</span><small>workspace</small></span>
			{mobile ? <SheetClose asChild><IconButton label="关闭菜单"><MorphIcon icon={PanelLeftClose} spring="smooth" size="1em" /></IconButton></SheetClose>
				: <IconButton label={compact ? "展开侧栏" : "收起侧栏"} onClick={toggle} aria-expanded={!compact}><MorphIcon icon={compact ? PanelLeftOpen : PanelLeftClose} spring="smooth" size="1em" /></IconButton>}
		</motion.div>
		<motion.div className="sidebar-navigation" {...props}>
			<div className="sidebar-expanded" inert={compact} aria-hidden={compact}>
				<div className="sidebar-workbench">
					<div className="workbench-workspace"><WorkspacePicker gui={gui} close={close} /></div>
					<SidebarWorkbench key={gui.cwd} gui={gui} close={close} />
				</div>
			</div>
			{!mobile && <div className="sidebar-compact sidebar-scroll" inert={!compact} aria-hidden={!compact}>
				<div className="workspace-controls" data-compact="true">
					<WorkspacePicker gui={gui} close={close} compact />
					<Hint content="新建会话" side="right">
						<Button variant="outline" className="new-session" aria-label="新建会话" disabled={!gui.connected || !gui.sessionAction}
							onClick={() => { void gui.sessionAction?.({ action: "new" }).catch(gui.setError); close(); }}><Plus /></Button>
					</Hint>
				</div>
			</div>}
		</motion.div>
		<Toolbar.Root asChild orientation={compact ? "vertical" : "horizontal"} aria-label="侧栏工具"><motion.div className="sidebar-footer" {...props}>
			<ToolbarIconButton label="设置" disabled={!gui.connected} onClick={() => open("settings")}><Settings /></ToolbarIconButton>
			<ToolbarIconButton label="认证" disabled={!gui.canSubmit} onClick={() => open("auth")}><KeyRound /></ToolbarIconButton>
			<ToolbarIconButton label="模型" disabled={!gui.canSubmit} onClick={() => open("model")}><Cpu /></ToolbarIconButton>
			<ToolbarIconButton label="用量情况" tooltip={gui.usageLoading ? "正在查询用量…" : "用量情况"} className="usage-button"
				disabled={!gui.canSubmit && !gui.usageLoading} aria-disabled={!gui.canSubmit || gui.usageLoading} aria-busy={gui.usageLoading}
				onClick={() => { close(); void gui.openUsage(mobile); }}>
				<MorphIcon icon={gui.usageLoading ? LoaderCircle : Gauge} spring="smooth" size="1em" className={gui.usageLoading ? "animate-spin" : undefined} />
			</ToolbarIconButton>
			<ToolbarIconButton label="重载资源" disabled={!gui.canChangeSession} onClick={() => { close(); void gui.sessionAction?.({ action: "reload" }).catch(gui.setError); }}><RefreshCw /></ToolbarIconButton>
		</motion.div></Toolbar.Root>
	</>;
	return <>
		<aside className="sidebar" data-focus-region aria-label="侧栏" data-collapsed={collapsed} {...interaction}>{content(collapsed, false, animation)}</aside>
		<SheetContent className="mobile-sidebar" aria-describedby={undefined}>
			<SheetTitle className="sr-only">工作空间导航</SheetTitle>{content(false, true)}
		</SheetContent>
	</>;
});
