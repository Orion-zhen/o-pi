import type { InteractionHandlers } from "../interaction/interactive-session.ts";
import type { HostEvent } from "../../protocol/events.ts";
import type { SubagentRuns } from "../updates/subagent-runs.ts";
import type { HostSession } from "./host-session.ts";
import type { SessionDialogs } from "./dialogs.ts";

/** 交互只送达发起方。带会话标识的编辑即使切换页面也要交付。 */
export function sessionHandlers(owner: HostSession, dialogs: SessionDialogs, subagents: SubagentRuns): InteractionHandlers {
	function send(event: Extract<HostEvent, { type: "auth" | "editor" }>) {
		const client = owner.requestingClient;
		if (!client || client.closed) return;
		if (event.type === "editor" || client.selected === owner) client.emit(event);
	}

	return {
		ui: dialogs.context(),
		auth: {
			notify: value => send({ type: "auth", value }),
			connected: provider => owner.emit({ type: "feedback", message: `已连接 ${provider}`, tone: "success" }),
			prompt: prompt => dialogs.ask(prompt.type === "select"
				? { kind: "select", title: prompt.message, options: prompt.options.map(option => ({ label: `${option.label} [${option.id}]`, value: option.id })) }
				: { kind: prompt.type === "secret" ? "secret" : "input", title: prompt.message, placeholder: prompt.placeholder ?? "", initial: "" },
			{ signal: prompt.signal }),
		},
		approval: prompt => dialogs.approve(prompt),
		observeSubagent: subagents.observe,
		title: { changed: state => { owner.titleGeneration = state; owner.publishSnapshot(); } },
		changed: () => owner.publishSnapshot(),
		resourceWarnings: warnings => dialogs.resourceWarnings(warnings),
		attention: value => owner.host.notifyAttention(value),
		editor: (text, mode, images) => send({ type: "editor", sessionId: owner.id, text, mode, ...(images?.length && { images }) }),
	};
}
