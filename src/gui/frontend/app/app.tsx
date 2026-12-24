import { useRef, useState } from "react";
import { Toolbar } from "radix-ui";
import { AnimatePresence, motion } from "motion/react";
import { settle } from "@/ui/motion/transitions.ts";
import { LoaderCircle } from "lucide";
import { MorphIcon } from "morphicons/react";
import { StatusDot } from "@/ui/icon-shapes.ts";
import { Crossfade, Fade, Reveal } from "@/ui/motion/animated.tsx";
import { Inspector } from "./inspector.tsx";
import { TranscriptViewport } from "@/features/chat/transcript/transcript-viewport.tsx";
import { useSummaryLabel } from "@/features/sessions/use-summary-label.ts";
import { connectionLabels } from "@/connection/connection.ts";
import { useConversation, conversationStatus } from "./use-conversation.ts";
import { SessionConversation, ConversationPlaceholder } from "./conversation-content.tsx";
import { RegionBoundary } from "@/diagnostics/region-boundary.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { NotificationErrorContext, Notifications } from "@/ui/notifications.tsx";
import {
	Ellipsis,
	PanelLeft,
	PanelRight,
	RefreshCw,
} from "lucide-react";
import { AuthBanner } from "@/features/auth/auth-banner.tsx";
import { Dialog } from "./dialog.tsx";
import { Panel } from "./panels.tsx";
import { SettingsDialog } from "./settings/dialog.tsx";
import { Composer } from "@/features/chat/composer/composer.tsx";
import { Sidebar } from "./sidebar.tsx";
import { SessionInspector } from "./session-inspector.tsx";
import { SessionActions } from "@/features/sessions/session-actions.tsx";
import { SessionHeading } from "@/features/sessions/session-heading.tsx";
import { locationProtocol } from "../../../harness/workspace/remote/connections/target.ts";
import { navigateRegion } from "./region-navigation.ts";
import { useGui } from "./use-gui.ts";
import { useSidebarSwipe } from "./use-sidebar-swipe.ts";
import { useAndroid } from "./use-android.ts";
import { useStartupMotion } from "./welcome/use-startup-motion.ts";
import { StartupEntranceContext, type StartupRegion } from "@/ui/motion/startup-entrance.tsx";
import { isTouchInput } from "@/ui/input-mode.ts";
import { IconButton, ToolbarIconButton } from "@/ui/icon-button.tsx";
import { ResizeHandle, measurePane } from "@/ui/resize-handle.tsx";
import { Button } from "@/ui/button.tsx";
import { Sheet, SheetTrigger } from "@/ui/sheet.tsx";
import { TooltipProvider } from "@/ui/tooltip.tsx";
import { ImagePreviewProvider } from "@/ui/media/image-preview.tsx";

export function App() {
	const gui = useGui();
	const { session, navigation, editor, panels, inspector, connection, config, auth } = gui;
	const { status } = connection;
	const { panel } = panels;
	const { open: sessionPanelOpen, overlay } = inspector;
	const { columns, collapsed, drawer, setDrawer, toggle, close, measure } = gui.workspaceLayout;
	const docked = columns === "wide";
	const { content, sessionId, transcript, locate, clearLocation, obscured } = useConversation(gui);
	const ready = content.state === "ready" ? content : null;
	const snapshot = ready?.snapshot;
	const offline = content.state === "offline" ? content.snapshot : null;
	const dialog = session?.dialogs[0];
	const canInspect = navigation.canSubmit || !!offline;
	const swipe = useSidebarSwipe(columns === "single", setDrawer, canInspect || overlay ? inspector.setOpen : undefined);
	useAndroid(gui, close);
	const panelContent = useRef<HTMLDivElement>(null);
	const main = useRef<HTMLElement>(null);
	const showWelcome = ready !== null && !ready.located.preview && ready.located.contextCount === 0;
	const startup = useStartupMotion(showWelcome, !!content.snapshot);
	const [entrances] = useState(() => new Set<StartupRegion>());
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
	const protocol = locationProtocol(navigation.cwd)?.name.toUpperCase();
	const statusInfo = conversationStatus(gui, content, protocol);
	return (
		<NotificationErrorContext value={gui.notifications.reportError}><TooltipProvider>
			<ImagePreviewProvider sessionId={session?.target.id ?? null} fallbackFocus={main}><StartupEntranceContext value={entrances}>
			<Sheet open={drawer} drag={swipe.left} onOpenChange={setDrawer}>
				<div className="app" {...swipe.handlers} onKeyDown={navigateRegion} data-columns={columns} ref={measure} style={navigation.layout.style}>
					{columns && <RegionBoundary scope="sidebar"><Sidebar
						{...navigation}
						collapsed={collapsed}
						toggle={toggle} close={close} drawer={columns === "single"} inert={overlay}
					/></RegionBoundary>}
					{columns && columns !== "single" && !collapsed && <ResizeHandle label="调整左侧栏宽度" className="sidebar-resize" inert={overlay}
						value={navigation.layout.values.left} change={(value, persist) => navigation.layout.set("left", value, persist)}
						measure={handle => measurePane(handle, "left")} />}
					<AnimatePresence>{overlay && columns === "split" && <Fade className="inspector-shade" aria-hidden onClick={inspector.dismissOverlay} />}</AnimatePresence>
					<motion.div className="chat-workspace" layout="position" layoutDependency={columns} transition={settle}>
					<main className="main-panel" data-focus-region ref={main} tabIndex={-1} {...startup.interaction} inert={overlay} aria-hidden={overlay}>
						<RegionBoundary scope="toolbar"><header className="topbar" data-focus-fallback>
							<AnimatePresence initial={false}>{columns === "single" && <Fade className="flex">
								<SheetTrigger asChild><IconButton className="mobile-menu" label="菜单"><PanelLeft /></IconButton></SheetTrigger>
							</Fade>}</AnimatePresence>
							{content.state !== "placeholder" ? (
								<SessionHeading key={content.target.id} name={content.snapshot.name} titleGeneration={snapshot?.titleGeneration ?? null} send={content.send} />
							) : (
								<div className="session-heading" />
							)}
							<ConnectionStatus {...statusInfo} />
							<Toolbar.Root aria-label="会话工具" className="flex items-center gap-[inherit]">
								{!connection.connected && !connection.reconnecting && <ToolbarIconButton label="重新连接" onClick={connection.reconnect}><RefreshCw /></ToolbarIconButton>}
								{connection.connected && snapshot?.remoteDisconnected && <ToolbarIconButton label={`重新连接 ${protocol}`} disabled={!snapshot.canChangeSession}
									onClick={() => void navigation.globalSend({ action: "workspace", path: snapshot.cwd }).catch(navigation.setError)}><RefreshCw /></ToolbarIconButton>}
								{session ? <SessionActions key={`actions:${session.target.id}`} workspace={navigation} session={session} canSubmit={navigation.canSubmit}
									canCopySession={gui.canCopySession} openSystem={() => panels.openReport(session.query, "system")} setPanel={panels.setPanel} notifications={gui.notifications} />
									: <ToolbarIconButton label="会话操作" disabled><Ellipsis /></ToolbarIconButton>}
								<ToolbarIconButton
									className="inspector-toggle" label={sessionPanelOpen ? "收起会话信息" : "展开会话信息"}
									aria-expanded={sessionPanelOpen}
									disabled={!canInspect}
									onClick={() => {
										inspector.setOpen(!sessionPanelOpen);
										if (sessionPanelOpen) restoreFocus();
									}}
								><PanelRight /></ToolbarIconButton>
							</Toolbar.Root>
						</header></RegionBoundary>
						<div className="conversation-canvas" inert={connection.reconnecting}>
						<AnimatePresence initial={false}>
						<Feedback message={config.document?.state === "error" ? `界面配置无法加载：${config.document.message}` : ""} tone="error" variant="banner">
							<Button variant="ghost" size="sm" onClick={() => panels.setPanel({ kind: "settings" })}>打开设置</Button>
						</Feedback>
						{auth.auth && session && <Reveal key="auth"><AuthBanner auth={auth.auth} url={auth.authUrl} deviceCode={auth.deviceCode} send={session.send} error={auth.error} onError={auth.setError} /></Reveal>}
						</AnimatePresence>
						<div className="transcript-shell">
						<TranscriptViewport transcript={transcript} sessionId={sessionId ?? null} onLatest={() => { if (!content.located?.preview) clearLocation(); }}>
							<RegionBoundary scope="messages">
								{content.state === "placeholder" ? <ConversationPlaceholder content={content} setError={navigation.setError} />
									: <SessionConversation key={content.snapshot.sessionId} session={content} navigation={navigation} editor={editor} config={config} panels={panels} inspector={inspector} showWelcome={showWelcome} startup={startup}
										clearLocation={clearLocation} transcript={transcript} />}
							</RegionBoundary>
						</TranscriptViewport>
						<div className="conversation-resize-track" aria-label="对话宽度调整" onPointerMove={(event) => {
							const track = event.currentTarget;
							track.style.setProperty("--resize-y", `${event.clientY - track.getBoundingClientRect().top}px`);
						}}>
							{(["left", "right"] as const).map((edge) => <ResizeHandle key={edge} label={`调整对话宽度（${edge === "left" ? "左" : "右"}边缘）`} value={navigation.layout.values.conversation}
								change={(value, persist) => navigation.layout.set("conversation", value, persist)} measure={() => {
									const max = transcript.scroll.current?.clientWidth ?? 0;
									return { value: transcript.content.current?.getBoundingClientRect().width ?? 0, min: max * 0.4, max, scale: edge === "left" ? -2 : 2 };
								}} />)}
						</div>
						</div>
						{offline && <Feedback variant="banner" tone="warning" message={`${protocol} 未连接，当前仅可查看已保存的历史。${offline.connectionError}`}>
							<Button variant="outline" size="sm" disabled={!connection.connected || connection.navigating} onClick={() => {
								void navigation.globalSend({ action: "workspace", path: navigation.cwd }).catch(navigation.setError);
							}}>重新连接 {protocol}</Button>
						</Feedback>}
						{ready && <RegionBoundary scope="composer" key={ready.target.id}><Composer {...startup.composer}
							gui={{ workspaceMissing: navigation.workspaceMissing, setPanel: panels.setPanel, editor: editor.input, views: editor.views }}
							session={ready} contextCount={ready.located.contextCount} preferences={config.document?.state === "ready" ? config.document.value : undefined} onSubmit={transcript.followLatest} referenceVersion={editor.referenceVersion} /></RegionBoundary>}
						</div>
						<Notifications items={gui.notifications.items} dismiss={gui.notifications.dismiss}
							suspended={obscured} />
					</main>
					{docked && sessionPanelOpen && <ResizeHandle label="调整右侧栏宽度" className="info-resize"
						value={navigation.layout.values.right} change={(value, persist) => navigation.layout.set("right", value, persist)}
						measure={handle => measurePane(handle, "right")} />}
					{columns && <Inspector inspector={inspector} docked={docked} drag={swipe.right}>
						{session && <RegionBoundary scope="session-sidebar" key={sessionId}><SessionInspector session={session} inspector={inspector} workspace={navigation} locate={locate} /></RegionBoundary>}
					</Inspector>}
					</motion.div>
				</div>
			</Sheet>
			<AnimatePresence mode="wait">
			{panel?.kind === "settings" ? <RegionBoundary scope="settings" inline={false} key="settings" onFailure={panels.closePanel}>
				<SettingsDialog ref={panelContent} close={panels.closePanel} session={session} guiConfig={config.document} dispatch={navigation.globalSend} globalQuery={navigation.globalQuery} workspaceQuery={navigation.workspaceQuery}
					navigating={connection.navigating} connected={connection.connected} refreshGuiConfig={config.refresh} restoreFocus={restorePanelFocus} />
			</RegionBoundary> : panel && session?.state === "ready" && (
				<RegionBoundary scope="panel" inline={false} key={`${session.target.id}:${panel.kind}`} onFailure={panels.closePanel}><Panel
					ref={panelContent} restoreFocus={restorePanelFocus} close={panels.closePanel}
					panel={panel} snapshot={session.snapshot} send={session.send} query={session.query} onUsage={panels.updateUsage} canSubmit={navigation.canSubmit}
				/></RegionBoundary>
			)}
			</AnimatePresence>
			<AnimatePresence mode="wait">
			{session && dialog && <RegionBoundary scope="dialog" inline={false} key={dialog.id}>
				<Dialog restoreFocus={restoreFocus} dialog={dialog} send={session.send} reveal={() => session.query({ query: "approvalDetails", id: dialog.id })} />
			</RegionBoundary>}
			</AnimatePresence>
			</StartupEntranceContext></ImagePreviewProvider>
		</TooltipProvider></NotificationErrorContext>
	);
}

function ConnectionStatus({ label, spinning, summary }: ReturnType<typeof conversationStatus>) {
	const state = useSummaryLabel(summary ?? false) ?? label;
	return <div role="status" className="connection-status" data-state={label}>
		<MorphIcon icon={spinning ? LoaderCircle : StatusDot} spring="smooth" size="1em" className={spinning ? "animate-spin" : undefined} />
		<Crossfade value={state} />
	</div>;
}
