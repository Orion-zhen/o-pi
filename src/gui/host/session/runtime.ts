import { clampThinkingLevel, getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { InteractivePresentation } from "../../../harness/runtime/interactive/session.ts";
import type { GuiExecutionContext } from "./execution-context.ts";
import type { GuiModel } from "../../shared/protocol/state.ts";
import { loginPresentation } from "./login.ts";
import { exportSession } from "./files.ts";

/** 会话交互由发起操作的客户端呈现，状态变化通知所有订阅者。 */
export function guiPresentation(context: GuiExecutionContext): InteractivePresentation {
	const { dialogs } = context;
	const ui = dialogs.context();
	return {
		ui,
		auth: loginPresentation(dialogs, event => context.emit(event)),
		approval: (...args) => dialogs.approve(...args),
		observeSubagent: context.subagents.observe,
		title: { changed: state => { context.titleGeneration = state; context.publish(); } },
		changed: () => context.publish(),
		onModels: config => context.modelServices.bind(config),
		resourceWarnings: warnings => dialogs.resourceWarnings(warnings),
		attention: value => context.emit({ type: "notification", value }),
		usage: value => context.emit({ type: "panel", panel: { kind: "usage", value } }),
		export: (session, format) => exportSession(session, format, event => context.emit(event)),
		editor(text, mode) {
			if (mode === "replace") ui.setEditorText(text);
			else context.emit({ type: "editor", sessionId: context.id, text, mode });
		},
		show(view) {
			const { kind } = view;
			switch (kind) {
				case "tree": case "stats": case "telemetry": return context.emit({ type: "sessionTab", tab: kind });
				case "quit": return context.emit({ type: "close" });
				case "mcp": return context.emit({ type: "panel", panel: { kind: "settings", category: "mcp" } });
				case "lastReply": case "system": return context.emit({ type: "panel", panel: { kind, text: view.text } });
				default: return context.emit({ type: "panel", panel: { kind } });
			}
		},
	};
}

export function guiModel(model: Model<Api>): GuiModel {
	return {
		id: model.id, provider: model.provider, name: model.name, contextWindow: model.contextWindow,
		...(model.label !== undefined && { label: model.label }),
		...(model.rank !== undefined && { rank: model.rank }),
		thinking: {
			levels: getSupportedThinkingLevels(model),
			resolved: Object.fromEntries(MODEL_THINKING_LEVELS.map((level) => [level, clampThinkingLevel(model, level)])),
		},
	};
}
