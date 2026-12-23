import { useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { Toolbar } from "radix-ui";
import { Brain, Cpu } from "lucide-react";
import { Rocket, Zap } from "lucide";
import { MorphIcon } from "morphicons/react";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { CODEX_SPEEDS, type CodexSpeed } from "../../../../harness/models/codex-speed/types.ts";
import type { SessionFrame } from "@/features/sessions/session-state.ts";
import type { ClientAction } from "../../../../protocol/actions.ts";
import { Hint } from "@/ui/tooltip.tsx";
import { TextLoop } from "@/ui/motion/text-loop.tsx";
import { TextMorph } from "@/ui/motion/text-morph.tsx";
import { controlShift, listDepth } from "@/ui/motion/transitions.ts";
import { useTextWidth } from "@/ui/motion/use-text-width.ts";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, ToolbarSelectTrigger } from "@/ui/select.tsx";
import { modelCatalog, modelKey } from "../../../../client/model-catalog.ts";
import { ModelTitle } from "./model-title.tsx";
import "./models.css";

const manageModels = "manage-models";

function ParameterSelect<T extends string>({ options, value, disabled, change, children }: {
	options: readonly T[]; value: T; disabled: boolean; change: (value: T) => void; children: ReactNode;
}) {
	return <Select value={value} disabled={disabled} onValueChange={(next) => {
		const selected = options.find((option) => option === next);
		if (selected !== undefined) change(selected);
	}}>
		{children}
		<SelectContent>{options.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}</SelectContent>
	</Select>;
}

export function CodexSpeedControl({ speed, change, disabled, inMenu }: {
	speed: CodexSpeed; change: (speed: CodexSpeed) => void; disabled: boolean; inMenu?: boolean;
}) {
	const present = useIsPresent();
	const { text, width: textWidth } = useTextWidth();
	const accelerated = speed !== "normal";
	if (inMenu) return <ParameterSelect value={speed} options={CODEX_SPEEDS} change={change} disabled={disabled}>
		<SelectTrigger aria-label={`模型速度：${speed}`}>
			<span>模型速度：<TextMorph transition={controlShift}>{speed}</TextMorph></span>
		</SelectTrigger>
	</ParameterSelect>;
	return <motion.div className="flex shrink-0 overflow-clip" inert={!present} aria-hidden={!present}
		initial={{ width: 0, marginRight: "-0.25rem" }} animate={{ width: "auto", marginRight: "0rem" }}
		exit={{ width: 0, marginRight: "-0.25rem" }} transition={listDepth.transition}>
		<motion.div className="flex w-max shrink-0" initial={listDepth.hidden} animate={listDepth.visible} exit={listDepth.hidden} transition={listDepth.transition}>
			<ParameterSelect value={speed} options={CODEX_SPEEDS} change={change} disabled={disabled}>
				<Hint content={`模型速度：${speed}`}><ToolbarSelectTrigger disabled={disabled} className="codex-speed" data-speed={speed} aria-label={`模型速度：${speed}`}>
					<span className="codex-speed-label">
						<motion.span className="codex-speed-icon" initial={false} animate={{ x: accelerated ? -3 : 0 }} transition={controlShift}>
							<MorphIcon icon={speed === "ultrafast" ? Rocket : Zap} spring="smooth" size="1em" />
						</motion.span>
						<motion.span className="codex-speed-text" initial={false}
							animate={{ width: accelerated ? textWidth ?? "auto" : 0, marginLeft: accelerated ? "0.5em" : "0em" }} transition={controlShift}>
							<span ref={text} className="codex-speed-text-content"><TextMorph transition={controlShift}>{accelerated ? speed : ""}</TextMorph></span>
						</motion.span>
					</span>
				</ToolbarSelectTrigger></Hint>
			</ParameterSelect>
		</motion.div>
	</motion.div>;
}

export function ThinkingControl({ snapshot, change, disabled, toolbar = false }: {
	toolbar?: boolean; snapshot: SessionFrame; change: (level: SessionFrame["thinking"]) => void; disabled: boolean;
}) {
	const levels = snapshot.model?.thinking.levels ?? MODEL_THINKING_LEVELS;
	const Trigger = toolbar ? ToolbarSelectTrigger : SelectTrigger;
	return <ParameterSelect value={snapshot.thinking} options={levels} disabled={disabled} change={change}>
		<Hint content={toolbar ? `思考级别：${snapshot.thinking}` : undefined}>
			<Trigger disabled={disabled} aria-label="思考级别" aria-description={snapshot.thinking}>
				<TextLoop activeIndex={MODEL_THINKING_LEVELS.indexOf(snapshot.thinking)}>{snapshot.thinking}</TextLoop>
				{toolbar && <Brain className="parameter-icon" aria-hidden="true" />}
			</Trigger>
		</Hint>
	</ParameterSelect>;
}

export function ModelControls({ snapshot, change, disabled, openManager, compact }: {
	snapshot: SessionFrame; disabled: boolean; openManager: () => void; compact: boolean;
	change: (action: Extract<ClientAction, { action: "model" | "thinking" | "codexSpeed" }>) => void;
}) {
	const manageOnClose = useRef(false);
	const { available, scoped: models } = modelCatalog(snapshot);
	const current = snapshot.model ? modelKey(snapshot.model) : "";
	let activeIndex = models.findIndex((model) => modelKey(model) === current);
	if (snapshot.model && activeIndex < 0) {
		activeIndex = models.length;
		models.push(snapshot.model);
	}
	const byName = Map.groupBy(models, ({ name }) => name);
	return (
		<Toolbar.Root className="model-controls" aria-label="模型参数">
			{!compact && <AnimatePresence initial={false}>
				{snapshot.codexSpeed !== null && <CodexSpeedControl speed={snapshot.codexSpeed} change={(speed) => change({ action: "codexSpeed", speed })} disabled={disabled} />}
			</AnimatePresence>}
			<Select value={current} disabled={disabled} onValueChange={(value) => {
				if (value === manageModels) {
					manageOnClose.current = true;
					return;
				}
				const model = available.get(value);
				if (model) change({ action: "model", provider: model.provider, id: model.id });
			}}>
				<Hint content={current || "选择模型"}><ToolbarSelectTrigger disabled={disabled} className="model-control" aria-label="模型" aria-description={snapshot.model?.name}>
					<TextLoop activeIndex={activeIndex}>{snapshot.model?.name ?? "选择模型"}</TextLoop>
					<Cpu className="parameter-icon" aria-hidden="true" />
				</ToolbarSelectTrigger></Hint>
				<SelectContent onCloseAutoFocus={() => {
					if (!manageOnClose.current) return;
					manageOnClose.current = false;
					openManager();
				}}>
					{models.map((model) => (
						<SelectItem key={modelKey(model)} value={modelKey(model)} textValue={model.name}>
							<ModelTitle model={model} showLabel={byName.get(model.name)?.length !== 1} />
						</SelectItem>
					))}
					{models.length > 0 && <SelectSeparator className="my-1 h-px bg-border" />}
					<SelectItem value={manageModels} textValue="管理模型">
						<span className="flex items-center gap-2"><Cpu className="size-[1em]" aria-hidden="true" />管理模型</span>
					</SelectItem>
				</SelectContent>
			</Select>
			<ThinkingControl toolbar snapshot={snapshot} change={(level) => change({ action: "thinking", level })} disabled={disabled} />
		</Toolbar.Root>
	);
}
