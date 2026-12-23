import { isRemoteLocation } from "../../../../../harness/workspace/remote/connections/target.ts";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type Ref, type RefObject } from "react";
import { Toolbar } from "radix-ui";
import { resize } from "motion";
import { AnimatePresence, motion, type MotionStyle } from "motion/react";
import { settle } from "@/ui/motion/transitions.ts";
import { Crossfade, Reveal } from "@/ui/motion/animated.tsx";
import { FeedbackHighlight } from "@/ui/feedback-highlight.tsx";
import { AnimatedNumber } from "@/ui/motion/animated-number.tsx";
import { AnimatedBackground } from "@/ui/motion/animated-background.tsx";
import { Paperclip, Terminal } from "lucide-react";
import { Blocks, CodeXml, CornerUpRight, ListEnd, Wrench } from "lucide";
import { MorphIcon } from "morphicons/react";
import { QueuedMessages } from "./queued-messages.tsx";
import { Hint } from "@/ui/tooltip.tsx";
import { ToolbarIconButton } from "@/ui/icon-button.tsx";
import { Button } from "@/ui/button.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { Textarea } from "@/ui/input.tsx";
import { InputHistory } from "./input-history.tsx";
import { SendButton } from "./send-button.tsx";
import type { GuiPreferences } from "../../../../../protocol/config/preferences.ts";
import type { ReadySession } from "@/features/sessions/session-state.ts";
import { parseShellCommand } from "../../../../../harness/context/commands.ts";
import { commandUsage, draftCommand } from "../../../../../client/draft.ts";
import { canResumeSession, interruptAction } from "../../../../../client/interrupt.ts";
import { toolStatus } from "../../../../../client/tool-status.ts";
import type { SessionViews } from "@/features/sessions/session-views.ts";
import { ModelControls } from "@/features/models/model-controls.tsx";
import { modelSetup } from "@/features/models/model-setup.ts";
import { ContextUsage } from "./context-usage.tsx";
import { useSuggestionNavigation } from "./use-suggestion-navigation.ts";
import { useComposerQueries } from "./use-composer-queries.ts";
import { useFileDrop } from "./use-file-drop.ts";
import { useAttachments } from "./use-attachments.ts";
import { androidRequest } from "@/connection/android.ts";
import { AttachmentPreviews } from "./attachment-previews.tsx";
import { fileReference, trailingFileReference } from "../../../../../client/file-reference.ts";

function watchToolbarLayout(element: HTMLDivElement | null) {
	if (element) return resize(element, () => {
		element.querySelector<HTMLElement>(":focus-visible")?.scrollIntoView({ block: "nearest", inline: "nearest" });
	});
}

interface ComposerControls {
	workspaceMissing: boolean;
	setPanel: (panel: { kind: "model" | "tools" | "auth" }) => void;
	editor: RefObject<HTMLTextAreaElement | null>;
	views: SessionViews;
}
export function Composer({ ref, style, gui, session, contextCount, preferences, onSubmit, referenceVersion }: {
	ref: Ref<HTMLElement>; style: MotionStyle; gui: ComposerControls; session: Pick<ReadySession, "view" | "snapshot" | "send" | "query">; contextCount: number;
	preferences: GuiPreferences | undefined; onSubmit: () => void; referenceVersion: number;
}) {
	const { view, snapshot, send, query } = session;
	const { editor, views } = gui;
	const subscribe = useCallback((listener: () => void) => views.subscribe(view, listener), [views, view]);
	const { text: draft, images, files, behavior } = useSyncExternalStore(subscribe, () => view.draft);
	const setDraft = (text: string) => views.update(view, () => ({ text }));
	const initialReferenceVersion = useRef(referenceVersion);
	const running = snapshot.running;
	const shell = parseShellCommand(draft);
	const commandMode = !!shell;
	const commandLabel = shell?.excludeFromContext ? "执行命令且不加入模型上下文" : "执行命令";
	const { codemode, toolCount, mcpEnabled } = toolStatus(snapshot);
	const toolIcon = codemode ? CodeXml : mcpEnabled ? Blocks : Wrench;
	const [error, setError] = useState("");
	const reportError = (error: unknown) => setError(error instanceof Error ? error.message : String(error));
	const [inputHeight, setInputHeight] = useState<number>();
	useEffect(() => {
		if (editor.current) return resize(editor.current, (_, { height }) => setInputHeight(height));
	}, [editor]);
	const { active: activeSuggestion, enterSuggestions, ...suggestions } = useSuggestionNavigation(editor);
	const suggestionHighlight = useId();
	const { argumentChoices, fileChoices, requestFiles, error: queryError } = useComposerQueries(draft, query);
	const upload = useRef<HTMLInputElement>(null);
	const fileDrop = useFileDrop();
	const { attach, pending: attaching } = useAttachments(view, views, setError);
	const hasContent = Boolean(draft.trim() || images.length || files.length);
	const ready = snapshot.canSubmit && !gui.workspaceMissing && !attaching;
	const resume = ready && !hasContent && canResumeSession(snapshot);
	const canPrompt = resume || ready && hasContent;
	const setup = modelSetup(snapshot);
	const queuedCount = snapshot.queue.steering.length + snapshot.queue.followUp.length;
	const interrupt = running && (!hasContent || !snapshot.canSubmit || snapshot.compacting) ? interruptAction(snapshot) : undefined;
	const stopMode = snapshot.compacting ? (snapshot.compacting.kind === "branchSummary" ? "stop-summary" : "stop-compaction")
		: interrupt === "pause" ? "pause" : "stop";
	const steering = behavior === "steer";
	const behaviorIcon = steering ? CornerUpRight : ListEnd;
	const behaviorLabel = steering ? "Steering" : "Follow-up";
	const submit = () => {
		if (!canPrompt) return;
		if (setup && !draft.startsWith("/") && !commandMode) {
			gui.setPanel({ kind: setup.kind });
			return;
		}
		setError("");
		if (resume) {
			onSubmit();
			void send({ action: "resume" }).catch(reportError);
			return;
		}
		views.update(view, () => ({ text: "", images: [], files: [] }));
		onSubmit();
		void send({ action: "prompt", text: draft, images: images.map(({ id, ...image }) => image),
			files: files.map(({ name, text }) => ({ name, text })), behavior }).catch((error: unknown) => {
			reportError(error);
			views.update(view, (current) => ({
				text: current.text || draft,
				images: current.images.length ? current.images : images,
				files: [...files, ...current.files],
			}));
		});
	};
	const drop = async (files: File[]) => {
		setError("");
		if (!window.opi || isRemoteLocation(snapshot.cwd)) { await attach(files); return; }
		try {
			const drop = await window.opi.prepareDrop(snapshot.cwd, files);
			if (drop.kind === "cancel") return;
			if (drop.kind === "workspace") { await send({ action: "workspace", path: drop.path }); return; }
			const references = drop.references.map((path) => fileReference(path)).join("");
			if (references) views.appendReference(view, references);
			if (drop.attachments.length) await attach(files.filter((_, index) => drop.attachments.includes(index)));
		} catch (error) { reportError(error); }
	};
	const command = draftCommand(draft, snapshot.commands);
	const commands = !argumentChoices.length && /^\/\S*$/.test(draft)
		? snapshot.commands.filter(({ name }) => `/${name}`.startsWith(draft)) : [];
	function suggestion(id: string, label: string, insert: () => string, { description, hint }: {
		description?: string | undefined; hint?: string | undefined;
	}) {
		return <li key={id}><Hint content={hint}><Button variant="ghost" tabIndex={-1} data-suggestion={id}
			className={description === undefined ? "animated-background-target" : "suggestion-command animated-background-target"}
			onClick={() => { setDraft(insert()); editor.current?.focus(); }}>
			<AnimatedBackground active={activeSuggestion === id} layoutId={suggestionHighlight} />
			<span className="suggestion-label">{label}</span>
			{description !== undefined && <span className="suggestion-description">{description}</span>}
		</Button></Hint></li>;
	}
	return (
		<motion.footer className="composer" data-focus-region ref={ref} style={style}>
			<Feedback compact message={gui.workspaceMissing ? "工作目录不存在，无法发送消息。已保存的会话可在会话操作中复制到别处。" : ""} tone="warning" />
			<AnimatePresence initial={false}>
			{setup && contextCount > 0 && <Reveal><div className="flex flex-wrap items-center justify-center gap-2 pb-2 text-sm text-muted-foreground" role="status">
				<span>{setup.kind === "auth" ? "发送消息前，请先配置模型服务。" : "发送消息前，请先选择可用模型。"}</span>
				<Button variant="link" size="sm" disabled={!snapshot.canSubmit} onClick={() => gui.setPanel({ kind: setup.kind })}>{setup.action}</Button>
			</div></Reveal>}
			</AnimatePresence>
			<div
				className="composer-card"
				ref={fileDrop.ref}
				data-file-drop={fileDrop.state}
				data-command={commandMode}
				onDrop={(event) => {
					const files = [...event.dataTransfer.files];
					if (!files.length) return;
					event.preventDefault();
					void drop(files);
					editor.current?.focus({ preventScroll: true });
				}}
			>
				{referenceVersion !== initialReferenceVersion.current && <FeedbackHighlight key={referenceVersion} />}
				<div className="composer-scroll">
				<div className="composer-feedback">
					<Feedback compact message={error} tone="error" />
					<Feedback compact message={queryError} tone="warning" />
					<Feedback message={attaching ? "正在处理附件…" : ""} />
					<Feedback compact message={snapshot.pausing ? "暂停中，等待当前操作完成。点击停止可立即中断。" : ""} />
				</div>
				<AnimatePresence initial={false}>
				{queuedCount > 0 && (
					<Reveal key="queue"><QueuedMessages queue={snapshot.queue} clear={() => { void send({ action: "clearQueue" }).catch(reportError); }} /></Reveal>
				)}
				</AnimatePresence>
				<AttachmentPreviews images={images} files={files}
					removeImage={(id) => views.update(view, ({ images }) => ({ images: images.filter(image => image.id !== id) }))}
					removeFile={(id) => views.update(view, ({ files }) => ({ files: files.filter(file => file.id !== id) }))} />
				<AnimatePresence initial={false}>
				{commands.length + argumentChoices.length + fileChoices.length > 0 && <Reveal>
				<motion.ul layoutScroll {...suggestions} className="suggestions" aria-label="输入建议">
					{commands.map(item => suggestion(`command:${item.name}`, commandUsage(item), () => `/${item.name} `,
						{ description: item.description, hint: item.origin }))}
					{argumentChoices.map(({ label, value, description }) =>
						suggestion(`argument:${value}`, label, () => `${draft.replace(/\s.*$/s, "")} ${value}`, { description: description || undefined }))}
					{fileChoices.map(({ value: file }) => suggestion(`file:${file}`, file, () =>
						view.draft.text.replace(trailingFileReference, () => fileReference(file, file.endsWith("/"))), { hint: file }))}
				</motion.ul>
				</Reveal>}
				</AnimatePresence>
				<AnimatePresence initial={false}>
				{command?.argumentHint && <Reveal key="usage"><div className="composer-command-hint" role="status">
					<Crossfade value={commandUsage(command)}>
						<code><span className="text-foreground">/{command.name}</span> {command.argumentHint}</code>
					</Crossfade>
				</div></Reveal>}
				{commandMode && <Reveal key="shell"><div className="composer-command-hint" role="status">
					<Terminal aria-hidden="true" />
					<Crossfade value={commandLabel} />
				</div></Reveal>}
				</AnimatePresence>
				<motion.div className="composer-input" initial={false} animate={{ height: inputHeight ?? "auto" }} transition={settle}>
				<Textarea
					className="message-editor"
					data-focus-entry
					ref={editor}
					aria-label={commandMode ? commandLabel : "消息"}
					placeholder={resume ? "已暂停，点击继续或发送新指令…" : "描述你的任务，或输入 / 命令、@ 引用文件…"}
					rows={1}
					value={draft}
					onChange={(event) => setDraft(event.target.value)}
					onPaste={(event) => {
						const files = [...event.clipboardData.files];
						if (files.length) {
							event.preventDefault();
							void attach(files);
						}
					}}
					onKeyDown={(event) => {
						if (event.nativeEvent.isComposing || event.shiftKey || event.altKey) return;
						if (event.key === "Enter" && (event.ctrlKey || event.metaKey || preferences?.send_shortcut === "enter")) {
							event.preventDefault();
							submit();
							return;
						}
						if (event.key !== "Tab" || event.ctrlKey || event.metaKey) return;
						enterSuggestions(event);
						if (!event.defaultPrevented && requestFiles()) event.preventDefault();
					}}
				/>
				<div className="composer-drop-hint" role="status" aria-hidden={fileDrop.state === "idle"}>
					<Paperclip aria-hidden="true" />
					<span>{fileDrop.state === "over" ? "松开即可添加" : "拖到此处添加附件"}</span>
				</div>
				</motion.div>
				</div>
				<div className="composer-bottom" ref={watchToolbarLayout}>
					<Toolbar.Root className="composer-actions" aria-label="消息工具">
						<ToolbarIconButton label="附件" onClick={() => window.opiAndroid ? androidRequest({ kind: "attach" }) : upload.current?.click()}>
							<Paperclip />
						</ToolbarIconButton>
						<input
							ref={upload}
							className="hidden"
							aria-label="上传附件"
							type="file"
							multiple
							onChange={(event) => {
								void attach([...(event.target.files ?? [])]);
								event.target.value = "";
							}}
						/>
						<InputHistory history={snapshot.inputHistory} select={setDraft} focusEditor={() => editor.current?.focus()} />
						<ToolbarIconButton tooltip={`工具 · ${codemode ? "codemode" : "普通模式"}${mcpEnabled ? " · MCP 已启用" : ""}`}
							disabled={!snapshot.canSubmit}
							size="sm"
							className="tool-count"
							label={`工具：可用 ${toolCount} 个${codemode ? "，codemode 模式" : ""}${mcpEnabled ? "，MCP 已启用" : ""}`}
							onClick={() => gui.setPanel({ kind: "tools" })}
						>
							<MorphIcon icon={toolIcon} spring="smooth" size="1em" /><AnimatedNumber value={toolCount} />
						</ToolbarIconButton>
						<ToolbarIconButton
							label={`当前：${behaviorLabel}（${steering ? "引导" : "跟进"}），点击切换为 ${steering ? "Follow-up" : "Steering"}`}
							tooltip={steering ? "切换为跟进" : "切换为引导"}
							size="sm"
							className="message-behavior"
							onClick={() => views.update(view, ({ behavior }) => ({ behavior: behavior === "steer" ? "followUp" : "steer" }))}
						>
							<MorphIcon icon={behaviorIcon} spring="smooth" size="1em" /><span className="message-behavior-label"><Crossfade animateWidth value={behavior}>{behaviorLabel}</Crossfade></span>
						</ToolbarIconButton>
					</Toolbar.Root>
					<ModelControls snapshot={snapshot} change={(action) => { setError(""); void send(action).catch(reportError); }}
						disabled={!snapshot.canSubmit} openManager={() => gui.setPanel({ kind: "model" })} />
					<ContextUsage snapshot={snapshot} />
					<SendButton
						mode={interrupt ? stopMode : resume ? "resume" : commandMode ? "execute" : running ? steering ? "steer" : "follow-up" : "send"}
						onActivate={interrupt ? (gesture) => void send({ action: gesture === "sling" ? "abort" : interrupt }).catch(reportError) : submit}
						disabled={!interrupt && !canPrompt}
					/>
				</div>
			</div>
		</motion.footer>
	);
}
