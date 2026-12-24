import { useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { connectionLabels } from "@/connection/connection.ts";
import { RegionBoundary } from "@/diagnostics/region-boundary.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { isTouchInput } from "@/ui/platform/input-mode.ts";
import { ImagePreviewProvider } from "@/ui/media/image-preview.tsx";
import { Fade } from "@/ui/motion/animated.tsx";
import { StartupEntranceContext, type StartupRegion } from "@/ui/motion/startup-entrance.tsx";
import { settle } from "@/ui/motion/transitions.ts";
import { NotificationErrorContext, Notifications } from "@/ui/feedback/notifications.tsx";
import { ResizeHandle, measurePane } from "@/ui/layout/resize-handle.tsx";
import { Sheet } from "@/ui/dialogs/sheet.tsx";
import { TooltipProvider } from "@/ui/floating/tooltip.tsx";
import { Conversation } from "./conversation/conversation.tsx";
import { ConversationToolbar } from "./conversation/toolbar.tsx";
import { useConversation } from "./conversation/use-conversation.ts";
import { Dialog } from "./dialogs/dialog.tsx";
import { Inspector } from "./inspector/inspector.tsx";
import { SessionInspector } from "./inspector/session-inspector.tsx";
import { navigateRegion } from "./layout/region-navigation.ts";
import { useSidebarSwipe } from "./layout/use-sidebar-swipe.ts";
import { Panel } from "./panels/panel.tsx";
import { useAndroid } from "./platform/use-android.ts";
import { useDesktop } from "./platform/use-desktop.ts";
import { SettingsDialog } from "./settings/dialog.tsx";
import { Sidebar } from "./sidebar/sidebar.tsx";
import { useGui } from "./use-gui.ts";

export function App() {
	const gui = useGui();
	const { session, navigation, editor, panels, inspector, connection, config, notifications } = gui;
	const { status } = connection;
	const { panel } = panels;
	const { overlay } = inspector;
	const { columns, collapsed, drawer, setDrawer, toggle, close, measure } = gui.workspaceLayout;
	const docked = columns === "wide";
	const mobile = columns === "single";
	const dialog = session?.dialogs[0];
	const obscured = !!(dialog || overlay || drawer || panel);
	const view = useConversation(gui, obscured);
	const swipe = useSidebarSwipe(mobile, setDrawer, view.canInspect || overlay ? inspector.setOpen : undefined);
	useDesktop(navigation);
	useAndroid({
		navigation, session, views: editor.views, navigating: connection.navigating,
		closeOverlays() { close(); panels.closePanel(); inspector.dismissOverlay(); },
	});

	const [entrances] = useState(() => new Set<StartupRegion>());
	const panelContent = useRef<HTMLDivElement>(null);
	const main = useRef<HTMLElement>(null);
	const restoreFocus = () => (panelContent.current ?? (isTouchInput() ? null : editor.input.current) ?? main.current)?.focus({ preventScroll: true });
	const restorePanelFocus = () => {
		const menu = main.current?.querySelector<HTMLElement>(".mobile-menu");
		if (menu) menu.focus({ preventScroll: true });
		else restoreFocus();
	};
	if (status === "restarted" || connection.failure) return <main className="session-placeholder">
		<h1>{connectionLabels[status]}</h1><p>{connection.failure ?? "Web 服务已重启。"}</p>
		{status === "restarted" ? <Button onClick={() => window.location.reload()}>刷新页面</Button>
			: <Button onClick={connection.reconnect} disabled={status === "connecting"}>重新连接</Button>}
	</main>;

	const { layout } = navigation;
	return <NotificationErrorContext value={notifications.reportError}><TooltipProvider>
		<ImagePreviewProvider sessionId={session?.target.id ?? null} fallbackFocus={main}><StartupEntranceContext value={entrances}>
			<Sheet open={drawer} drag={swipe.left} onOpenChange={setDrawer}>
				<div className="app" {...swipe.handlers} onKeyDown={navigateRegion} data-columns={columns} ref={measure} style={layout.style}>
					{columns && <RegionBoundary scope="sidebar"><Sidebar {...navigation}
						collapsed={collapsed} toggle={toggle} close={close} drawer={mobile} inert={overlay} />
					</RegionBoundary>}
					{columns && !mobile && !collapsed && <ResizeHandle label="调整左侧栏宽度" className="sidebar-resize" inert={overlay}
						value={layout.values.left} change={(value, persist) => layout.set("left", value, persist)} measure={handle => measurePane(handle, "left")} />}
					<AnimatePresence>{overlay && columns === "split" && <Fade className="inspector-shade" aria-hidden onClick={inspector.dismissOverlay} />}</AnimatePresence>
					<motion.div className="chat-workspace" layout="position" layoutDependency={columns} transition={settle}>
						<main className="main-panel" data-focus-region ref={main} tabIndex={-1} {...view.startup.interaction} inert={overlay} aria-hidden={overlay}>
							<RegionBoundary scope="toolbar"><ConversationToolbar gui={gui} view={view} mobile={mobile} restoreFocus={restoreFocus} /></RegionBoundary>
							<Conversation gui={gui} view={view} />
							<Notifications items={notifications.items} dismiss={notifications.dismiss} suspended={obscured} />
						</main>
						{docked && inspector.open && <ResizeHandle label="调整右侧栏宽度" className="info-resize"
							value={layout.values.right} change={(value, persist) => layout.set("right", value, persist)} measure={handle => measurePane(handle, "right")} />}
						{columns && <Inspector inspector={inspector} docked={docked} drag={swipe.right}>
							{session && <RegionBoundary scope="session-sidebar" key={view.sessionId}>
								<SessionInspector session={session} inspector={inspector} workspace={navigation} locate={view.locate} />
							</RegionBoundary>}
						</Inspector>}
					</motion.div>
				</div>
			</Sheet>
			<AnimatePresence mode="wait">
				{panel?.kind === "settings" ? <RegionBoundary scope="settings" inline={false} key="settings" onFailure={panels.closePanel}>
					<SettingsDialog ref={panelContent} close={panels.closePanel} session={session} guiConfig={config.document} dispatch={navigation.globalSend} globalQuery={navigation.globalQuery} workspaceQuery={navigation.workspaceQuery}
						navigating={connection.navigating} connected={connection.connected} refreshGuiConfig={config.refresh} restoreFocus={restorePanelFocus} />
				</RegionBoundary> : panel && session?.state === "ready" && (
					<RegionBoundary scope="panel" inline={false} key={`${session.target.id}:${panel.kind}`} onFailure={panels.closePanel}>
						<Panel ref={panelContent} restoreFocus={restorePanelFocus} close={panels.closePanel}
							panel={panel} snapshot={session.snapshot} send={session.send} query={session.query} onUsage={panels.updateUsage} canSubmit={navigation.canSubmit} />
					</RegionBoundary>
				)}
			</AnimatePresence>
			<AnimatePresence mode="wait">
				{session && dialog && <RegionBoundary scope="dialog" inline={false} key={dialog.id}>
					<Dialog restoreFocus={restoreFocus} dialog={dialog} send={session.send} reveal={() => session.query({ query: "approvalDetails", id: dialog.id })} />
				</RegionBoundary>}
			</AnimatePresence>
		</StartupEntranceContext></ImagePreviewProvider>
	</TooltipProvider></NotificationErrorContext>;
}
