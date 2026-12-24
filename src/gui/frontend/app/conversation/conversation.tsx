import { AnimatePresence } from "motion/react";
import { RegionBoundary } from "@/diagnostics/region-boundary.tsx";
import { AuthBanner } from "@/features/auth/auth-banner.tsx";
import { Composer } from "@/features/chat/composer/composer.tsx";
import { TranscriptViewport } from "@/features/chat/transcript/transcript-viewport.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { Reveal } from "@/ui/motion/animated.tsx";
import { ResizeHandle } from "@/ui/layout/resize-handle.tsx";
import type { Gui, Navigation } from "../use-gui.ts";
import { ConversationPlaceholder, SessionConversation } from "./content.tsx";
import type { ConversationView } from "./use-conversation.ts";

type CanvasState = Pick<Gui, "session" | "auth" | "editor"> & {
	connection: Pick<Gui["connection"], "connected" | "reconnecting" | "navigating">;
	config: Pick<Gui["config"], "document">;
	inspector: Pick<Gui["inspector"], "open" | "openSubagent">;
	navigation: Pick<Navigation, "cwd" | "workspaceMissing" | "layout" | "globalSend" | "setError" | "setPanel" | "openFile" | "workspaceQuery" | "canSubmit">;
};

export function Conversation({ gui, view }: { gui: CanvasState; view: ConversationView }) {
	const { session, auth, editor, navigation, connection, inspector } = gui;
	const { content, sessionId, transcript, clearLocation, protocol, showWelcome, startup } = view;
	const config = gui.config.document;
	const preferences = config?.state === "ready" ? config.value : undefined;
	return <div className="conversation-canvas" inert={connection.reconnecting}>
		<AnimatePresence initial={false}>
			<Feedback message={config?.state === "error" ? `界面配置无法加载：${config.message}` : ""} tone="error" variant="banner">
				<Button variant="ghost" size="sm" onClick={() => navigation.setPanel({ kind: "settings" })}>打开设置</Button>
			</Feedback>
			{auth.auth && session && <Reveal key="auth"><AuthBanner auth={auth.auth} url={auth.authUrl} deviceCode={auth.deviceCode} send={session.send} error={auth.error} onError={auth.setError} /></Reveal>}
		</AnimatePresence>
		<div className="transcript-shell">
			<TranscriptViewport transcript={transcript} sessionId={sessionId ?? null} onLatest={() => { if (!content.located?.preview) clearLocation(); }}>
				<RegionBoundary scope="messages">
					{content.state === "placeholder" ? <ConversationPlaceholder content={content} setError={navigation.setError} />
						: <SessionConversation key={content.snapshot.sessionId} session={content} navigation={navigation} editor={editor} inspector={inspector}
							openFileLinksExternally={preferences?.open_file_links_externally === true} showWelcome={showWelcome} startup={startup}
							clearLocation={clearLocation} transcript={transcript} />}
				</RegionBoundary>
			</TranscriptViewport>
			<ConversationResize layout={navigation.layout} transcript={transcript} />
		</div>
		{content.state === "offline" && <Feedback variant="banner" tone="warning" message={`${protocol} 未连接，当前仅可查看已保存的历史。${content.snapshot.connectionError}`}>
			<Button variant="outline" size="sm" disabled={!connection.connected || connection.navigating} onClick={() => {
				void navigation.globalSend({ action: "workspace", path: navigation.cwd }).catch(navigation.setError);
			}}>重新连接 {protocol}</Button>
		</Feedback>}
		{content.state === "ready" && <RegionBoundary scope="composer" key={content.target.id}><Composer {...startup.composer}
			gui={{ workspaceMissing: navigation.workspaceMissing, setPanel: navigation.setPanel, editor: editor.input, views: editor.views }}
			session={content} contextCount={content.located.contextCount} preferences={preferences} onSubmit={transcript.followLatest} referenceVersion={editor.referenceVersion} /></RegionBoundary>}
	</div>;
}

function ConversationResize({ layout, transcript }: { layout: Navigation["layout"]; transcript: ConversationView["transcript"] }) {
	return <div className="conversation-resize-track" aria-label="对话宽度调整" onPointerMove={(event) => {
		const track = event.currentTarget;
		track.style.setProperty("--resize-y", `${event.clientY - track.getBoundingClientRect().top}px`);
	}}>
		{(["left", "right"] as const).map((edge) => <ResizeHandle key={edge} label={`调整对话宽度（${edge === "left" ? "左" : "右"}边缘）`} value={layout.values.conversation}
			change={(value, persist) => layout.set("conversation", value, persist)} measure={() => {
				const max = transcript.scroll.current?.clientWidth ?? 0;
				return { value: transcript.content.current?.getBoundingClientRect().width ?? 0, min: max * 0.4, max, scale: edge === "left" ? -2 : 2 };
			}} />)}
	</div>;
}
