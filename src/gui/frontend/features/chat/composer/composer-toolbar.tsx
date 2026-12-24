import { useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { Toolbar } from "radix-ui";
import { resize } from "motion";
import { AnimatePresence, motion } from "motion/react";
import { Ellipsis, Paperclip } from "lucide-react";
import { Blocks, CodeXml, CornerUpRight, ListEnd, Wrench } from "lucide";
import { MorphIcon } from "morphicons/react";
import { androidRequest } from "../../../../shared/protocol/android.ts";
import { CodexSpeedControl, ModelControls } from "@/features/models/model-controls.tsx";
import type { ReadySession } from "@/features/sessions/session-state.ts";
import { IconButton, ToolbarIconButton } from "@/ui/controls/icon-button.tsx";
import { Crossfade, Fade } from "@/ui/motion/animated.tsx";
import { AnimatedNumber } from "@/ui/motion/animated-number.tsx";
import { settle } from "@/ui/motion/transitions.ts";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/floating/popover.tsx";
import { toolStatus } from "../../../../../client/tool-status.ts";
import type { ComposerControls } from "./composer.tsx";
import { ContextUsage } from "./context-usage.tsx";
import { InputHistory } from "./input-history.tsx";

function watchToolbarLayout(element: HTMLDivElement | null) {
	if (element) return resize(element, () => {
		element.querySelector<HTMLElement>(":focus-visible")?.scrollIntoView({ block: "nearest", inline: "nearest" });
	});
}

export function ComposerToolbar({ compact, more, gui, session: { snapshot, view }, attach, setDraft, change, children }: {
	compact: boolean; more: RefObject<HTMLButtonElement | null>; gui: ComposerControls; session: Pick<ReadySession, "snapshot" | "view">;
	attach: (files: File[]) => Promise<void>; setDraft: (text: string) => void; change: ComponentProps<typeof ModelControls>["change"]; children: ReactNode;
}) {
	const upload = useRef<HTMLInputElement>(null);
	const [open, setOpen] = useState(false);
	const { codemode, toolCount, mcpEnabled } = toolStatus(snapshot);
	const { behavior } = view.draft;
	const steering = behavior === "steer";
	const behaviorLabel = steering ? "Steering" : "Follow-up";
	const history = <InputHistory inMenu={compact} history={snapshot.inputHistory} select={setDraft} focusEditor={() => {
		setOpen(false);
		gui.editor.current?.focus();
	}} />;
	const BehaviorButton = compact ? IconButton : ToolbarIconButton;
	const behaviorButton = <BehaviorButton label={`当前：${behaviorLabel}（${steering ? "引导" : "跟进"}），点击切换为 ${steering ? "Follow-up" : "Steering"}`}
		tooltip={steering ? "切换为跟进" : "切换为引导"} size="sm" className="message-behavior"
		onClick={() => {
			gui.views.update(view, () => ({ behavior: steering ? "followUp" : "steer" }));
			setOpen(false);
		}}
	>
		<MorphIcon icon={steering ? CornerUpRight : ListEnd} spring="smooth" size="1em" />
		<span className="message-behavior-label"><Crossfade animateWidth value={behavior}>{behaviorLabel}</Crossfade></span>
	</BehaviorButton>;
	const context = <ContextUsage snapshot={snapshot} inMenu={compact} />;
	return <motion.div className="composer-bottom" ref={watchToolbarLayout} layout="position" layoutDependency={compact} transition={settle}>
		<Toolbar.Root className="composer-actions" aria-label="消息工具">
			<ToolbarIconButton label="附件" onClick={() => window.opiAndroid ? androidRequest(window.opiAndroid, { kind: "attach" }) : upload.current?.click()}>
				<Paperclip />
			</ToolbarIconButton>
			<input ref={upload} className="hidden" aria-label="上传附件" type="file" multiple onChange={(event) => {
				void attach([...(event.target.files ?? [])]);
				event.target.value = "";
			}} />
			<AnimatePresence initial={false} mode="popLayout">
				{!compact && <Fade key="history" className="flex">{history}</Fade>}
				<ToolbarIconButton key="tools" className="tool-count" size={compact ? "icon" : "sm"} disabled={!snapshot.canSubmit}
					label={`工具：可用 ${toolCount} 个${codemode ? "，codemode 模式" : ""}${mcpEnabled ? "，MCP 已启用" : ""}`}
					tooltip={`工具 · ${codemode ? "codemode" : "普通模式"}${mcpEnabled ? " · MCP 已启用" : ""}`}
					onClick={() => gui.setPanel({ kind: "tools" })}
				>
					<MorphIcon icon={codemode ? CodeXml : mcpEnabled ? Blocks : Wrench} spring="smooth" size="1em" />
					{!compact && <AnimatedNumber value={toolCount} />}
				</ToolbarIconButton>
				{!compact && <Fade key="behavior" className="flex">{behaviorButton}</Fade>}
			</AnimatePresence>
		</Toolbar.Root>
		<ModelControls snapshot={snapshot} compact={compact} change={change} disabled={!snapshot.canSubmit} openManager={() => gui.setPanel({ kind: "model" })} />
		<AnimatePresence initial={false} mode="popLayout">
			{!compact && <Fade className="flex">{context}</Fade>}
		</AnimatePresence>
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild><IconButton ref={more} className="composer-more" label="更多消息工具"><Ellipsis /></IconButton></PopoverTrigger>
			{compact && <PopoverContent className="composer-tools" aria-label="更多消息工具" side="top" align="end" inert={!open}
				onCloseAutoFocus={(event) => {
					if (document.activeElement === gui.editor.current) event.preventDefault();
				}}>
				{history}
				{behaviorButton}
				{snapshot.codexSpeed !== null && <CodexSpeedControl inMenu speed={snapshot.codexSpeed} disabled={!snapshot.canSubmit}
					change={(speed) => change({ action: "codexSpeed", speed })} />}
				{context}
			</PopoverContent>}
		</Popover>
		{children}
	</motion.div>;
}
