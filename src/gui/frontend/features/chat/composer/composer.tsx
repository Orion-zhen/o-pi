import { isRemoteLocation } from "../../../../../harness/workspace/remote/connections/target.ts";
import { useEffect, useId, useRef, useState } from "react";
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
import { Textarea } from "@/ui/textarea.tsx";
import { InputHistory } from "./input-history.tsx";
import { SendButton } from "./send-button.tsx";
import type { Ref, RefObject } from "react";
import type { GuiPreferences } from "../../../../shared/config/preferences.ts";
import type { ReadySession } from "@/features/sessions/session-state.ts";
import type { GuiPanel } from "../../../../shared/protocol/state.ts";
import type { SessionViews } from "@/features/sessions/session-views.ts";
import { useSessionDraft } from "@/features/sessions/use-session-draft.ts";
import { ModelControls } from "@/features/models/model-controls.tsx";
import { modelSetup } from "@/features/models/model-setup.ts";
import { ContextUsage } from "./context-usage.tsx";
import { useSuggestionNavigation } from "./use-suggestion-navigation.ts";
import { useComposerQueries } from "./use-composer-queries.ts";
import { useFileDrop } from "./use-file-drop.ts";
import { useAttachments } from "./use-attachments.ts";
import { AttachmentPreviews } from "./attachment-previews.tsx";
import { fileReference, trailingFileReference } from "../../../../shared/file-reference.ts";

function watchToolbarLayout(element: HTMLDivElement | null) {
	if (element) return resize(element, () => {
		element.querySelector<HTMLElement>(":focus-visible")?.scrollIntoView({ block: "nearest", inline: "nearest" });
	});
}

interface ComposerControls {
	connected: boolean;
	canSubmit: boolean;
	workspaceMissing: boolean;
	setPanel: (panel: GuiPanel | undefined) => void;
	editor: RefObject<HTMLTextAreaElement | null>;
	views: SessionViews;
}
export function Composer({ ref, style, gui, session, contextCount, preferences, onSubmit, referenceVersion }: {
	ref: Ref<HTMLElement>; style: MotionStyle; gui: ComposerControls; session: ReadySession; contextCount: number;
	preferences: GuiPreferences | undefined; onSubmit: () => void; referenceVersion: number;
}) {
	const { view, snapshot, send, query } = session;
	const { draft, setDraft, images, setImages, files, setFiles, behavior, setBehavior } = useSessionDraft(view, gui.views);
	const initialReferenceVersion = useRef(referenceVersion);
	const running = snapshot.running;
	const commandMode = draft.startsWith("!");
	const commandLabel = draft.startsWith("!!") ? "执行命令且不加入模型上下文" : "执行命令";
	const codemode = snapshot.modelTools.includes("codemode");
	const toolCount = codemode ? snapshot.tools.filter((tool) => tool.name !== "codemode"
		&& (tool.callable || tool.exposure === "model-only" && tool.enabled)).length : snapshot.modelTools.length;
	const mcpEnabled = snapshot.tools.some((tool) => tool.mcp && tool.enabled);
	const toolIcon = codemode ? CodeXml : mcpEnabled ? Blocks : Wrench;
	const {
		connected,
		editor,
	} = gui;
	const [error, setError] = useState("");
	const reportError = (error: unknown) => setError(error instanceof Error ? error.message : String(error));
	const [inputHeight, setInputHeight] = useState<number>();
	useEffect(() => {
		if (editor.current) return resize(editor.current, (_, { height }) => setInputHeight(height));
	}, [editor]);
	const { active: activeSuggestion, enterSuggestions, ...suggestions } = useSuggestionNavigation(editor);
	const suggestionHighlight = useId();
	const { argumentChoices, fileChoices, requestFiles, error: queryError } = useComposerQueries({ draft, connected, query });
	const upload = useRef<HTMLInputElement>(null);
	const fileDrop = useFileDrop();
	const { attach, pending: attaching } = useAttachments(view, gui.views, setError);
	const hasContent = Boolean(draft.trim() || images.length || files.length);
	const canPrompt = gui.canSubmit && !gui.workspaceMissing && hasContent && !attaching;
	const setup = modelSetup(snapshot);
	const queuedCount = snapshot.queue.steering.length + snapshot.queue.followUp.length;
	const stopping = !!snapshot.compacting || running && (!hasContent || snapshot.remoteDisconnected);
	const stopMode = snapshot.compacting ? (snapshot.compacting.kind === "branchSummary" ? "stop-summary" : "stop-compaction") : "stop";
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
		gui.views.update(view, (current) => ({ ...current, text: "", images: [], files: [] }));
		onSubmit();
		void send({ action: "prompt", text: draft, images: images.map(({ id, ...image }) => image),
			files: files.map(({ name, text }) => ({ name, text })), behavior }).catch((error: unknown) => {
			reportError(error);
			gui.views.update(view, (current) => ({ ...current,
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
			if (references) setDraft((text) => `${text}${text && !/\s$/.test(text) ? " " : ""}${references}`);
			if (drop.attachments.length) await attach(files.filter((_, index) => drop.attachments.includes(index)));
		} catch (error) { setError(error instanceof Error ? error.message : String(error)); }
	};
	const choices =
		argumentChoices.length === 0 && /^\/\S*$/.test(draft)
			? snapshot.commands.filter((command) => `/${command.name}`.startsWith(draft))
			: [];
	return (
		<motion.footer className="composer" data-focus-region ref={ref} style={style}>
			<Feedback compact message={gui.workspaceMissing ? "工作目录不存在，无法发送消息。已保存的会话可在会话操作中复制到别处。" : ""} tone="warning" />
			<AnimatePresence initial={false}>
			{setup && contextCount > 0 && <Reveal><div className="flex flex-wrap items-center justify-center gap-2 pb-2 text-sm text-muted-foreground" role="status">
				<span>{setup.kind === "auth" ? "发送消息前，请先配置模型服务。" : "发送消息前，请先选择可用模型。"}</span>
				<Button variant="link" size="sm" disabled={!gui.canSubmit} onClick={() => gui.setPanel({ kind: setup.kind })}>{setup.action}</Button>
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
				</div>
				<AnimatePresence initial={false}>
				{queuedCount > 0 && (
					<Reveal key="queue"><QueuedMessages queue={snapshot.queue} clear={() => { void send({ action: "clearQueue" }).catch(reportError); }} /></Reveal>
				)}
				</AnimatePresence>
				<AttachmentPreviews images={images} files={files}
					removeImage={(id) => setImages((images) => images.filter((image) => image.id !== id))}
					removeFile={(id) => setFiles((files) => files.filter((file) => file.id !== id))} />
				<AnimatePresence initial={false}>
				{choices.length + argumentChoices.length + fileChoices.length > 0 && <Reveal>
				<motion.ul layoutScroll {...suggestions} className="suggestions" aria-label="输入建议">
					{choices.map((choice) => (
						<li key={choice.name}>
							<Hint content={choice.origin}><Button
								variant="ghost"
								tabIndex={-1}
								className="suggestion-command animated-background-target"
								data-suggestion={`command:${choice.name}`}
								onClick={() => {
									setDraft(`/${choice.name} `);
									editor.current?.focus();
								}}
							>
								<AnimatedBackground active={activeSuggestion === `command:${choice.name}`} layoutId={suggestionHighlight} />
								<span className="suggestion-label">/{choice.name}</span>
								<span className="suggestion-description">{choice.description}</span>
							</Button></Hint>
						</li>
					))}
					{argumentChoices.map((item) => (
						<li key={item.value}>
							<Button
								variant="ghost"
								tabIndex={-1}
								className={`animated-background-target${item.description ? " suggestion-command" : ""}`}
								data-suggestion={`argument:${item.value}`}
								onClick={() => {
									setDraft(`${draft.replace(/\s.*$/s, "")} ${item.value}`);
									editor.current?.focus();
								}}
							>
								<AnimatedBackground active={activeSuggestion === `argument:${item.value}`} layoutId={suggestionHighlight} />
								<span className="suggestion-label">{item.label}</span>
								{item.description && <span className="suggestion-description">{item.description}</span>}
							</Button>
						</li>
					))}
					{fileChoices.map((file) => (
						<li key={file}>
							<Hint content={file}><Button
								variant="ghost"
								tabIndex={-1}
								className="animated-background-target"
								data-suggestion={`file:${file}`}
								onClick={() => {
									const reference = fileReference(file, file.endsWith("/"));
									setDraft((text) => text.replace(trailingFileReference, () => reference));
									editor.current?.focus();
								}}
							>
								<AnimatedBackground active={activeSuggestion === `file:${file}`} layoutId={suggestionHighlight} />
								<span className="suggestion-label">{file}</span>
							</Button></Hint>
						</li>
					))}
				</motion.ul>
				</Reveal>}
				</AnimatePresence>
				<AnimatePresence initial={false}>
				{commandMode && <Reveal><div className="composer-command-hint" role="status">
					<Terminal aria-hidden="true" />
					<Crossfade value={commandLabel}>{commandLabel}</Crossfade>
				</div></Reveal>}
				</AnimatePresence>
				<motion.div className="composer-input" initial={false} animate={{ height: inputHeight ?? "auto" }} transition={settle}>
				<Textarea
					className="message-editor"
					data-focus-entry
					ref={editor}
					aria-label={commandMode ? commandLabel : "消息"}
					placeholder="描述你的任务，或输入 / 命令、@ 引用文件…"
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
						<ToolbarIconButton label="附件" onClick={() => upload.current?.click()}>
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
						<InputHistory history={snapshot.history} select={setDraft} focusEditor={() => editor.current?.focus()} />
						<ToolbarIconButton tooltip={`工具 · ${codemode ? "codemode" : "普通模式"}${mcpEnabled ? " · MCP 已启用" : ""}`}
							disabled={!gui.canSubmit}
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
							onClick={() => setBehavior((current) => current === "steer" ? "followUp" : "steer")}
						>
							<MorphIcon icon={behaviorIcon} spring="smooth" size="1em" /><span className="message-behavior-label"><Crossfade value={behavior}>{behaviorLabel}</Crossfade></span>
						</ToolbarIconButton>
					</Toolbar.Root>
					<div className="composer-controls">
						<ModelControls snapshot={snapshot} change={(action) => { setError(""); void send(action).catch(reportError); }}
							disabled={!gui.canSubmit} openManager={() => gui.setPanel({ kind: "model" })} />
						<ContextUsage snapshot={snapshot} />
						<SendButton
							mode={stopping ? stopMode : commandMode ? "execute" : running ? steering ? "steer" : "follow-up" : "send"}
							onActivate={stopping ? () => void send({ action: "abort" }).catch(reportError) : submit}
							disabled={!connected || !stopping && !canPrompt}
						/>
					</div>
				</div>
			</div>
		</motion.footer>
	);
}
