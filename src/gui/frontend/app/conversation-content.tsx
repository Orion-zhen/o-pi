import { isRemoteLocation } from "../../../harness/remote-workspaces/connections/target.ts";
import { useCallback, useMemo } from "react";
import { AnimatePresence } from "motion/react";
import type { useStartupMotion } from "./welcome/use-startup-motion.ts";
import { Fade } from "@/ui/motion/animated.tsx";
import { BashExecution } from "@/features/chat/messages/message.tsx";
import { MessageActionsProvider } from "@/features/chat/messages/message-footer.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { Button } from "@/ui/button.tsx";
import { DisclosureMemoryContext } from "@/ui/disclosure-memory.ts";
import { FileLinksContext } from "@/ui/content/file-links.ts";
import { Transcript } from "@/features/chat/transcript/transcript.tsx";
import { locateTranscript } from "@/features/chat/transcript/transcript-location.ts";
import type { TranscriptSource } from "@/features/chat/transcript/transcript-items.ts";
import type { useTranscriptScroll } from "@/features/chat/transcript/use-transcript-scroll.ts";
import { LoaderCircle } from "lucide-react";
import { NoticeGroupView, groupNotices } from "@/features/chat/messages/notices.tsx";
import { Welcome } from "./welcome/welcome.tsx";
import { WelcomeSurface } from "./welcome/welcome-surface.tsx";
import { StartupChangelog } from "./welcome/startup-changelog.tsx";
import type { useGui } from "./use-gui.ts";
import type { SessionView } from "@/features/sessions/session-state.ts";

type Props = Pick<ReturnType<typeof useGui>, "session" | "startupError" | "navigation" | "editor" | "config" | "panels" | "availableVersion" | "changelog"> & {
	target: string | undefined; showWelcome: boolean; placeholder: "正在加载" | "选择工作区";
	startup: Pick<ReturnType<typeof useStartupMotion>, "time" | "enterWelcome">;
	clearLocation: () => void;
	transcript: Pick<ReturnType<typeof useTranscriptScroll>, "toEntry" | "followLatest">;
};

/** 就绪会话拥有消息组件，加载阶段不构造半成品消息视图。 */
export function ConversationContent(props: Props) {
	const { session, navigation } = props;
	if (session && session.state !== "loading") return <SessionConversation key={session.target.id} {...props} session={session} />;
	return <>
		{props.startupError !== null ? <div className="session-placeholder"><Feedback tone="error" message={props.startupError} /></div>
		: <Fade className="session-placeholder" role="status">{props.placeholder === "正在加载" && <LoaderCircle className="animate-spin" aria-hidden="true" />}<h1>{props.placeholder}</h1></Fade>}
		{session && groupNotices(session.notices).map((group) => <NoticeGroupView key={group.anchor} group={group} live
			clear={(ids) => { void session.send({ action: "clearNotices", ids }).catch(navigation.setError); }} />)}
	</>;
}

function SessionConversation({ navigation, editor, config, panels, availableVersion, changelog, session, target, showWelcome, startup, clearLocation, transcript }: Props & { session: Exclude<SessionView, { state: "loading" }> }) {
	const { snapshot: history, notices, send, view } = session;
	const snapshot = session.state === "ready" ? session.snapshot : null;
	const { cwd, openFile, setError } = navigation;
	const preferences = config.document;
	const openFileLinksExternally = preferences?.state === "ready" && preferences.value.openFileLinksExternally;
	const fileLinks = useMemo(() => ({ cwd, openFile: (path: string) => {
		if (openFileLinksExternally && window.opi && !isRemoteLocation(cwd)) {
			void window.opi.openFile(cwd, path).catch((error: unknown) => setError(`无法打开文件：${error instanceof Error ? error.message : String(error)}`));
		} else openFile(path);
	} }), [cwd, openFile, setError, openFileLinksExternally]);
	const located = useMemo(() => locateTranscript(history, target), [history.entries, history.contextEntryIds, history.leafId, target]);
	const source = useMemo(() => ({ ...(snapshot && !located.preview ? snapshot : {
		models: snapshot?.models ?? [], streamingMessage: null, liveTools: [], streaming: false, retrying: false, compacting: false,
	}), messages: located.messages,
	} satisfies TranscriptSource), [snapshot, located]);
	const count = located.contextCount;
	const noticeGroups = useMemo(() => groupNotices(notices), [notices]);
	const inlineGroups = useMemo(() => located.preview ? [] : noticeGroups, [located.preview, noticeGroups]);
	const noticeTail = count + (snapshot?.streamingMessage ? 1 : 0);
	const clearNoticeGroup = useCallback((ids: string[]) => { void send({ action: "clearNotices", ids }).catch(setError); }, [send, setError]);
	const inlineNotices = !located.preview && count > 0;
	return <>
		{availableVersion && !located.preview && <div className="startup-version" role="status">Pi v{availableVersion} 版本可用</div>}
		{changelog.changelog && !located.preview && <StartupChangelog value={changelog.changelog} shown={changelog.changelogShown} />}
		<AnimatePresence initial={false} mode="wait" presenceAffectsLayout={false}>
			{snapshot && showWelcome && <Fade key={`welcome-${snapshot.sessionId}`} initial={false} className="welcome">
				<WelcomeSurface {...startup}><Welcome snapshot={snapshot} editor={editor} canSubmit={navigation.canSubmit} setPanel={panels.setPanel} /></WelcomeSurface>
			</Fade>}
			{(count > 0 || located.preview) && <Fade className="flex min-w-0 flex-col" key={located.preview ? `${history.sessionId}:${target}` : history.sessionId}
				onAnimationComplete={() => { if (target) transcript.toEntry(target); }}>
				{located.preview && <div className="toolbar" role="status">正在只读预览历史分支或已压缩消息<Button variant="outline" onClick={() => { clearLocation(); requestAnimationFrame(transcript.followLatest); }}>返回当前会话</Button></div>}
				<FileLinksContext value={snapshot ? fileLinks : null}><DisclosureMemoryContext value={view.disclosures}>
					<MessageActionsProvider entries={located.entriesById} visible={snapshot !== null && !panels.sessionPanelOpen} send={send}>
						<Transcript source={source} entryIds={located.entryIds} prunedToolCallIds={located.prunedToolCallIds} groups={inlineGroups} tail={noticeTail} clear={clearNoticeGroup} />
					</MessageActionsProvider>
				</DisclosureMemoryContext></FileLinksContext>
			</Fade>}
		</AnimatePresence>
		{snapshot && !located.preview && snapshot.bashCommand !== null && <BashExecution command={snapshot.bashCommand} output={snapshot.bashOutput} />}
		<AnimatePresence initial={false}>{!inlineNotices && noticeGroups.map((group) =>
			<NoticeGroupView key={group.anchor} group={group} live={group.anchor >= noticeTail} clear={clearNoticeGroup} />)}</AnimatePresence>
	</>;
}
