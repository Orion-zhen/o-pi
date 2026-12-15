import { discoverAgents, type AgentDefinition } from "../../../context/resources/agents.ts";
import type { SubagentSelection } from "../types.ts";

export function agentSettings(agent: AgentDefinition, availableTools: ReadonlySet<string>, fallback: string | undefined) {
	const model = agent.model ?? fallback;
	return {
		...(model && { model }),
		tools: agent.tools.filter(tool => availableTools.has(tool)),
	};
}

export async function prepareAgent(name: string, selection: SubagentSelection): Promise<SubagentSelection> {
	const { agents, warnings } = await discoverAgents();
	const agent = agents.find(candidate => candidate.name === name);
	if (!agent) {
		const available = agents.map(candidate => candidate.name).join(", ") || "none";
		throw new Error(`Unknown profile "${name}". Available profiles: ${available}.`);
	}
	const profile = { body: agent.body.trim(), projectContext: agent.projectContext };
	return { ...selection, ...agentSettings(agent, new Set(selection.tools), selection.model), profile, warnings };
}
