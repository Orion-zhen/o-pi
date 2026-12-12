import type { AgentMessage } from "@earendil-works/pi-agent-core";

export function remoteRequestMessages(messages: AgentMessage[]): AgentMessage[] {
	if (!messages.some(m => m.role === "bashExecution" && m.fullOutputPath)) return messages;
	return messages.map(m => {
		if (m.role !== "bashExecution" || !m.fullOutputPath) return m;
		const { fullOutputPath: _hostPath, ...message } = m;
		return { ...message, fullOutputError: "Full output is only available on the host" };
	});
}
