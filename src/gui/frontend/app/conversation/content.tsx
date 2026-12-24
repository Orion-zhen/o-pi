import { fileResourceUrl } from "../../../shared/file-resource.ts";
import { isRemoteLocation } from "../../../../harness/workspace/remote/connections/target.ts";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { SessionStream } from "@/features/sessions/session-state.ts";
import { AnimatePresence } from "motion/react";
import type { useStartupMotion } from "../welcome/use-startup-motion.ts";
import { Fade } from "@/ui/motion/animated.tsx";
import { BashExecution } from "@/features/chat/messages/message.tsx";
import { OpenSubagent } from "@/features/chat/tools/subagent-progress.tsx";
import { MessageActionsProvider } from "@/features/chat/messages/message-footer.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { DisclosureMemoryContext } from "@/ui/layout/disclosure-memory.ts";
import { FileLinksContext, fileLinkResolver } from "@/ui/content/file-links.ts";
import { Transcript } from "@/features/chat/transcript/transcript.tsx";
import type { ConversationContent } from "./use-conversation.ts";
import { useRemote } from "@/connection/use-remote.ts";
import { ImagePreviewButton } from "@/ui/media/image-preview.tsx";
import type { Query, WorkspaceQuery } from "../../../../protocol/queries.ts";
import { PayloadQueryContext } from "@/connection/query-context.ts";
import { idleTranscript, type TranscriptSource } from "../../../../client/chat/items.ts";
import type { useTranscriptScroll } from "@/features/chat/transcript/use-transcript-scroll.ts";
import { LoaderCircle } from "lucide-react";
import { NoticeGroupView, groupNotices } from "@/features/chat/messages/notices.tsx";
import { Welcome } from "../welcome/welcome.tsx";
import { WelcomeSurface } from "../welcome/welcome-surface.tsx";
import type { Gui, Navigation } from "../use-gui.ts";

type Props = {
	navigation: Pick<Navigation, "cwd" | "openFile" | "setError" | "workspaceQuery" | "canSubmit" | "setPanel">;
	editor: Pick<Gui["editor"], "input" | "setDraft">;
	inspector: Pick<Gui["inspector"], "open" | "openSubagent">;
	openFileLinksExternally: boolean;
	session: Exclude<ConversationContent, { state: "placeholder" }>; showWelcome: boolean;
	startup: Pick<ReturnType<typeof useStartupMotion>, "time" | "enterWelcome">;
	clearLocation: () => void;
	transcript: Pick<ReturnType<typeof useTranscriptScroll>, "toEntry" | "followLatest" | "scroll">;
};

export function ConversationPlaceholder({ content, setError }: {
	content: Extract<ConversationContent, { state: "placeholder" }>; setError: (error: unknown) => void;
}) {
	const { loading: session, error, label, spinning } = content;
	return <>
		{error !== null ? <div className="session-placeholder"><Feedback tone="error" message={error} /></div>
		: <Fade className="session-placeholder" role="status">{spinning && <LoaderCircle className="animate-spin" aria-hidden="true" />}<h1>{label}</h1></Fade>}
		{session && groupNotices(session.notices).map((group) => <NoticeGroupView key={group.anchor} group={group} live
			clear={(ids) => { void session.send({ action: "clearNotices", ids }).catch(setError); }} />)}
	</>;
}

function WorkspaceImage({ query, cwd, path, label, hint }: { query: Query<WorkspaceQuery>; cwd: string; path: string; label: string; hint: string }) {
	const load = useCallback(async () => {
		const { content } = await query({ query: "previewFile", cwd, path });
		if (content.kind === "unavailable") throw new Error(content.reason);
		return content.kind === "image" ? fileResourceUrl(content) : undefined;
	}, [query, cwd, path]);
	const { result } = useRemote(load);
	if (result.state === "error") return <span role="alert">{result.message}</span>;
	const src = result.state === "ready" ? result.value : undefined;
	return <ImagePreviewButton src={src} alt={label} hint={hint}>
		<img className="attachment" src={src} alt={label} loading="lazy" />
	</ImagePreviewButton>;
}

const idleStream = new SessionStream(idleTranscript);

export function SessionConversation({ navigation, editor, openFileLinksExternally, inspector, session, showWelcome, startup, clearLocation, transcript }: Props) {
	const { snapshot: history, notices, send, query, view, located, entryId: target } = session;
	const snapshot = session.state === "ready" ? session.snapshot : null;
	const { cwd, openFile, setError, workspaceQuery } = navigation;
	const homeDirectory = snapshot?.homeDirectory;
	const fileLinks = useMemo(() => {
		if (homeDirectory === undefined) return null;
		const links = {
			resolve: fileLinkResolver(cwd, homeDirectory),
			renderImage: (path: string, label: string, hint: string) => <WorkspaceImage query={workspaceQuery} cwd={cwd} path={path} label={label} hint={hint} />,
		};
		const desktop = openFileLinksExternally && !isRemoteLocation(cwd) && window.opi;
		if (!desktop) return { ...links, openFile };
		return { ...links, openFile(path: string) {
			void desktop.openFile(cwd, path).catch((error: unknown) => setError(`无法打开文件：${error instanceof Error ? error.message : String(error)}`));
		} };
	}, [cwd, homeDirectory, openFile, setError, openFileLinksExternally, workspaceQuery]);
	const stream = session.stream ?? idleStream;
	const live = useSyncExternalStore(stream.subscribe, stream.read);
	// 预览只切换展示内容，通知锚点始终属于当前会话。
	const display = located.preview ? null : live;
	const source = useMemo<TranscriptSource>(() => {
		const { messages } = located;
		if (snapshot && display) return { ...snapshot, ...display, messages };
		return { ...idleTranscript, models: snapshot?.models ?? idleTranscript.models, messages };
	}, [snapshot, located, display]);
	const count = located.contextCount;
	const noticeGroups = useMemo(() => groupNotices(notices), [notices]);
	const noticeTail = count + (live.streamingMessage ? 1 : 0);
	const clearNoticeGroup = useCallback((ids: string[]) => { void send({ action: "clearNotices", ids }).catch(setError); }, [send, setError]);
	const inlineNotices = useMemo(() => !located.preview && count > 0
		? { groups: noticeGroups, tail: noticeTail, clear: clearNoticeGroup } : undefined,
		[located.preview, count, noticeGroups, noticeTail, clearNoticeGroup]);
	return <OpenSubagent value={inspector.openSubagent}><PayloadQueryContext value={query}>
		<AnimatePresence initial={false} mode="wait" presenceAffectsLayout={false}>
			{snapshot && showWelcome && <Fade key={`welcome-${snapshot.sessionId}`} initial={false} className="welcome">
				<WelcomeSurface {...startup}><Welcome snapshot={snapshot} editor={editor} canSubmit={navigation.canSubmit} setPanel={navigation.setPanel} /></WelcomeSurface>
			</Fade>}
			{(count > 0 || located.preview) && <Fade className="flex min-w-0 flex-col" key={located.preview ? `${history.sessionId}:${target}` : history.sessionId}
				onAnimationComplete={() => { if (target) transcript.toEntry(target); }}>
				{located.preview && <div className="toolbar" role="status">正在只读预览历史分支或已压缩消息<Button variant="outline" onClick={() => { clearLocation(); requestAnimationFrame(transcript.followLatest); }}>返回当前会话</Button></div>}
				<FileLinksContext value={fileLinks}><DisclosureMemoryContext value={view.disclosures}>
					<MessageActionsProvider entries={located.entriesById} root={transcript.scroll} visible={!inspector.open} send={snapshot ? send : undefined}>
						<Transcript source={source} entryIds={located.entryIds} notices={inlineNotices} />
					</MessageActionsProvider>
				</DisclosureMemoryContext></FileLinksContext>
			</Fade>}
		</AnimatePresence>
		{snapshot && !located.preview && snapshot.bashCommand !== null && <BashExecution command={snapshot.bashCommand} output={snapshot.bashOutput} />}
		<AnimatePresence initial={false}>{!inlineNotices && noticeGroups.map((group) =>
			<NoticeGroupView key={group.anchor} group={group} live={group.anchor >= noticeTail} clear={clearNoticeGroup} />)}</AnimatePresence>
	</PayloadQueryContext></OpenSubagent>;
}
