import { LoaderCircle } from "lucide";
import { Ellipsis, PanelLeft, PanelRight, RefreshCw } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { MorphIcon } from "morphicons/react";
import { Toolbar } from "radix-ui";
import type { SessionSnapshot } from "../../../../protocol/session-snapshot.ts";
import { connectionLabels } from "@/connection/connection.ts";
import { SessionActions } from "@/features/sessions/session-actions.tsx";
import { SessionHeading } from "@/features/sessions/session-heading.tsx";
import { useSummaryLabel } from "@/features/sessions/use-summary-label.ts";
import type { WorkspaceSelectionView } from "@/features/workspace/workspace-selection.tsx";
import { IconButton, ToolbarIconButton } from "@/ui/controls/icon-button.tsx";
import { StatusDot } from "@/ui/icons/icon-shapes.ts";
import { Crossfade, Fade } from "@/ui/motion/animated.tsx";
import { SheetTrigger } from "@/ui/dialogs/sheet.tsx";
import type { Gui, Navigation } from "../use-gui.ts";
import type { ConversationView } from "./use-conversation.ts";

type ToolbarState = Pick<Gui, "session" | "canCopySession"> & {
	connection: Pick<Gui["connection"], "connected" | "reconnecting" | "status" | "reconnect">;
	navigation: WorkspaceSelectionView & Pick<Navigation, "canSubmit" | "setPanel" | "setError">;
	inspector: Pick<Gui["inspector"], "open" | "setOpen">;
	panels: Pick<Gui["panels"], "openReport">;
	notifications: Pick<Gui["notifications"], "notify">;
};

type Status = { label: string; spinning?: boolean; summary?: SessionSnapshot["compacting"] };

function conversationStatus({ connection, session }: ToolbarState, { content, protocol }: ConversationView): Status {
	if (!connection.connected) return { label: connectionLabels[connection.reconnecting ? "connecting" : connection.status] };
	if (content.state === "offline") return { label: `${protocol} 未连接` };
	if (content.state === "ready" && content.snapshot.remoteDisconnected) return { label: `${protocol} 已断开` };
	if (session?.dialogs.length) return { label: "等待操作" };
	if (content.state === "placeholder") return content.error !== null ? { label: "启动失败" } : content;
	if (content.snapshot.running) return { label: "运行中", spinning: true, summary: content.snapshot.compacting };
	return { label: "就绪" };
}

function ConnectionStatus({ label, spinning, summary }: Status) {
	const state = useSummaryLabel(summary ?? false) ?? label;
	return <div role="status" className="connection-status" data-state={label}>
		<MorphIcon icon={spinning ? LoaderCircle : StatusDot} spring="smooth" size="1em" className={spinning ? "animate-spin" : undefined} />
		<Crossfade value={state} />
	</div>;
}

export function ConversationToolbar({ gui, view, mobile, restoreFocus }: {
	gui: ToolbarState; view: ConversationView; mobile: boolean; restoreFocus: () => void;
}) {
	const { session, navigation, connection, inspector, panels } = gui;
	const { content, protocol, canInspect } = view;
	const snapshot = content.state === "ready" ? content.snapshot : null;
	return <header className="topbar" data-focus-fallback>
		<AnimatePresence initial={false}>{mobile && <Fade className="flex">
			<SheetTrigger asChild><IconButton className="mobile-menu" label="菜单"><PanelLeft /></IconButton></SheetTrigger>
		</Fade>}</AnimatePresence>
		{content.state !== "placeholder" ? (
			<SessionHeading key={content.target.id} name={content.snapshot.name} titleGeneration={snapshot?.titleGeneration ?? null} send={content.send} />
		) : <div className="session-heading" />}
		<ConnectionStatus {...conversationStatus(gui, view)} />
		<Toolbar.Root aria-label="会话工具" className="flex items-center gap-[inherit]">
			{!connection.connected && !connection.reconnecting && <ToolbarIconButton label="重新连接" onClick={connection.reconnect}><RefreshCw /></ToolbarIconButton>}
			{connection.connected && snapshot?.remoteDisconnected && <ToolbarIconButton label={`重新连接 ${protocol}`} disabled={!snapshot.canChangeSession}
				onClick={() => void navigation.globalSend({ action: "workspace", path: snapshot.cwd }).catch(navigation.setError)}><RefreshCw /></ToolbarIconButton>}
			{session ? <SessionActions key={`actions:${session.target.id}`} workspace={navigation} session={session} canSubmit={navigation.canSubmit}
				canCopySession={gui.canCopySession} openSystem={() => panels.openReport(session.query, "system")} setPanel={navigation.setPanel} notifications={gui.notifications} />
				: <ToolbarIconButton label="会话操作" disabled><Ellipsis /></ToolbarIconButton>}
			<ToolbarIconButton className="inspector-toggle" label={inspector.open ? "收起会话信息" : "展开会话信息"}
				aria-expanded={inspector.open} disabled={!canInspect} onClick={() => {
					inspector.setOpen(!inspector.open);
					if (inspector.open) restoreFocus();
				}}><PanelRight /></ToolbarIconButton>
		</Toolbar.Root>
	</header>;
}
