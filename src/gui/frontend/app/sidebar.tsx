import { memo } from "react";
import { Plus } from "lucide-react";
import { PanelLeftClose, PanelLeftOpen } from "lucide";
import { MorphIcon } from "morphicons/react";
import { motion } from "motion/react";
import { settle } from "@/ui/motion/transitions.ts";
import type { SidebarView } from "./use-gui.ts";
import { SidebarWorkbench } from "./sidebar-workbench.tsx";
import { useSessionHistory } from "@/features/sessions/session-history.tsx";
import { useFilePane } from "@/features/workspace/use-workbench.ts";
import { SidebarTools } from "./sidebar-tools.tsx";
import { useSectionEntrance } from "@/ui/motion/startup-entrance.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { Button } from "@/ui/button.tsx";
import { WorkspacePicker } from "@/features/workspace/workspace-picker.tsx";
import { SheetClose, SheetContent, SheetTitle } from "@/ui/sheet.tsx";
import { Hint } from "@/ui/tooltip.tsx";

export const Sidebar = memo(function Sidebar({ collapsed, toggle, close, drawer, inert, ...gui }: SidebarView & {
	collapsed: boolean; toggle: () => void; close: () => void; drawer: boolean; inert: boolean;
}) {
	const { animation, interaction } = useSectionEntrance("left");
	const history = useSessionHistory(gui);
	const files = useFilePane(gui.cwd);
	const content = (compact: boolean, mobile: boolean, props?: typeof animation) => <>
		<motion.div className="sidebar-brand" data-focus-fallback {...props}>
			{mobile ? <WorkspacePicker gui={gui} close={close} /> : <span className="brand" aria-hidden={compact}>
				<span className="app-logo" aria-hidden="true" /><span>opi</span><small>workspace</small>
			</span>}
			{mobile ? <SheetClose asChild><IconButton label="关闭菜单"><MorphIcon icon={PanelLeftClose} spring="smooth" size="1em" /></IconButton></SheetClose>
				: <IconButton label={compact ? "展开侧栏" : "收起侧栏"} onClick={toggle} aria-expanded={!compact}><MorphIcon icon={compact ? PanelLeftOpen : PanelLeftClose} spring="smooth" size="1em" /></IconButton>}
		</motion.div>
		<motion.div className="sidebar-navigation" {...props}>
			<div className="sidebar-expanded" inert={compact} aria-hidden={compact}>
				<div className="sidebar-workbench">
					{!mobile && <div className="workbench-workspace"><WorkspacePicker gui={gui} close={close} /></div>}
					<SidebarWorkbench key={gui.cwd} gui={gui} close={close} history={history} files={files} />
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
		<motion.div className="sidebar-footer" {...props}>
			<SidebarTools gui={gui} vertical={compact} mobile={mobile} close={close} />
		</motion.div>
	</>;
	if (drawer) return <SheetContent className="mobile-sidebar" aria-describedby={undefined}
		onCloseAutoFocus={event => {
			if (document.activeElement !== document.body) event.preventDefault();
		}}>
		<SheetTitle className="sr-only">工作空间导航</SheetTitle>{content(false, true)}
	</SheetContent>;
	return <motion.aside className="sidebar" data-focus-region aria-label="侧栏" data-collapsed={collapsed} inert={inert} aria-hidden={inert}
		initial={false} animate={{ "--span": collapsed ? 0 : 1 }} transition={settle} {...interaction}>
		{content(collapsed, false, animation)}
	</motion.aside>;
});
