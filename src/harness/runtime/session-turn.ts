import type { Agent, AgentContext, AgentMessage } from "@earendil-works/pi-agent-core";
import { getCurrentSystemMessage, type SystemMessage } from "@earendil-works/pi-ai";
import type { SessionManager } from "../session/manager.ts";
import { diffSystemPromptSections } from "../system-prompt/sections.ts";

export function projectRequest(manager: SessionManager, context: AgentContext, agent: Agent): AgentContext {
	return { ...context, messages: manager.buildSessionProjection().messages, tools: agent.state.tools.slice() };
}

export function systemPatch(messages: AgentMessage[], sections: Record<string, string>): SystemMessage | undefined {
	const changes = diffSystemPromptSections(getCurrentSystemMessage(messages)?.sections ?? {}, sections);
	return changes ? { role: "system", content: "", sections: changes, timestamp: Date.now() } : undefined;
}

export function persistMessage(manager: SessionManager, message: AgentMessage): string | undefined {
	switch (message.role) {
		case "custom": return manager.appendCustomMessageEntry(message.customType, message.content, message.display, message.details);
		case "system": case "user": case "assistant": case "toolResult": return manager.appendMessage(message);
		// 摘要和 Shell 输出由发起操作的服务写入，不在事件订阅中重复追加。
		case "branchSummary": case "compactionSummary": case "bashExecution": return undefined;
	}
}

/** core 等待 agent_end 的异步订阅者后才返回。此时才能处理刚入队的消息或开始重试。 */
export async function runSessionTurn(agent: Agent, messages: AgentMessage[], aborted: () => boolean, next: () => boolean | Promise<boolean>) {
	await agent.prompt(messages);
	while (!aborted() && await next() && !aborted()) await agent.continue();
}
