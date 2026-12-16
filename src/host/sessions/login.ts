import type { AuthHandlers } from "../interaction/models.ts";
import type { ClientEvent } from "../../protocol/events.ts";
import type { SessionDialogs } from "./dialogs.ts";

export function loginHandlers(dialogs: SessionDialogs, emit: (event: ClientEvent) => void): AuthHandlers {
	return {
		notify: value => emit({ type: "auth", value }),
		connected: provider => emit({ type: "feedback", message: `已连接 ${provider}`, tone: "success" }),
		prompt: prompt => dialogs.ask(prompt.type === "select"
			? { kind: "select", title: prompt.message, options: prompt.options.map(option => ({ label: `${option.label} [${option.id}]`, value: option.id })) }
			: { kind: prompt.type === "secret" ? "secret" : "input", title: prompt.message, placeholder: prompt.placeholder ?? "", initial: "" },
		{ signal: prompt.signal }),
	};
}
