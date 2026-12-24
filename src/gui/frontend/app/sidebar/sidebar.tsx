import { memo, useMemo } from "react";
import { Plus } from "lucide-react";
import { PanelLeftClose, PanelLeftOpen } from "lucide";
import { MorphIcon } from "morphicons/react";
import { motion } from "motion/react";
import { settle } from "@/ui/motion/transitions.ts";
import type { Navigation } from "../use-gui.ts";
import { SidebarWorkbench } from "./workbench.tsx";
import { useSessionHistory } from "@/features/sessions/session-history.tsx";
import { useFilePane } from "@/features/workspace/use-workbench.ts";
import { SidebarTools } from "./tools.tsx";
import { StartupEntranceContext, type StartupRegion, useSectionEntrance } from "@/ui/motion/startup-entrance.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { WorkspacePicker } from "@/features/workspace/workspace-picker.tsx";
import { SheetClose, SheetContent, SheetTitle } from "@/ui/dialogs/sheet.tsx";
import { Hint } from "@/ui/floating/tooltip.tsx";

export const Sidebar = memo(function Sidebar({ collapsed, toggle, close, drawer, inert, ...gui }: Navigation & {
	collapsed: boolean; toggle: () => void; close: () => void; drawer: boolean; inert: boolean;
}) {
	const { animation, interaction } = useSectionEntrance("left");
	const listEntrances = useMemo(() => new Set<StartupRegion>(), [gui.cwd]);
	const history = useSessionHistory(gui);
	const files = useFilePane(gui.cwd);
	const compact = !drawer && collapsed;
	const entrance = drawer ? undefined : animation;
	const footer = (vertical: boolean) => <div className="sidebar-footer">
		<SidebarTools gui={gui} vertical={vertical} mobile={drawer} close={close} />
	</div>;
	const content = <>
		<motion.div className="sidebar-brand" data-focus-fallback {...entrance}>
			{drawer ? <WorkspacePicker gui={gui} close={close} /> : <span className="brand" aria-hidden={compact}>
				<span className="app-logo" aria-hidden="true" /><span>opi</span><small>workspace</small>
			</span>}
			{drawer ? <SheetClose asChild><IconButton label="关闭菜单"><MorphIcon icon={PanelLeftClose} spring="smooth" size="1em" /></IconButton></SheetClose>
				: <IconButton label={compact ? "展开侧栏" : "收起侧栏"} onClick={toggle} aria-expanded={!compact}><MorphIcon icon={compact ? PanelLeftOpen : PanelLeftClose} spring="smooth" size="1em" /></IconButton>}
		</motion.div>
		<motion.div className="sidebar-navigation" {...entrance}>
			<div className="sidebar-expanded" inert={compact} aria-hidden={compact}>
				<div className="sidebar-workbench">
					{!drawer && <div className="workbench-workspace"><WorkspacePicker gui={gui} close={close} /></div>}
					<StartupEntranceContext value={listEntrances}>
						<SidebarWorkbench key={gui.cwd} gui={gui} close={close} history={history} files={files} />
					</StartupEntranceContext>
				</div>
				{footer(false)}
			</div>
			{!drawer && <div className="sidebar-compact" inert={!compact} aria-hidden={!compact}>
				<div className="workspace-controls">
					<WorkspacePicker gui={gui} close={close} compact />
					<Hint content="新建会话" side="right">
						<Button variant="outline" className="new-session" aria-label="新建会话" disabled={!gui.connected || !gui.sessionAction}
							onClick={() => { void gui.sessionAction?.({ action: "new" }).catch(gui.setError); close(); }}><Plus /></Button>
					</Hint>
				</div>
				{footer(true)}
			</div>}
		</motion.div>
	</>;
	if (drawer) return <SheetContent className="mobile-sidebar" aria-describedby={undefined}
		onCloseAutoFocus={event => {
			if (document.activeElement !== document.body) event.preventDefault();
		}}>
		<SheetTitle className="sr-only">工作空间导航</SheetTitle>{content}
	</SheetContent>;
	return <motion.aside className="sidebar" data-focus-region aria-label="侧栏" data-collapsed={collapsed} inert={inert} aria-hidden={inert}
		initial={false} animate={{ "--span": collapsed ? 0 : 1 }} transition={settle} {...interaction}>
		{content}
	</motion.aside>;
});
