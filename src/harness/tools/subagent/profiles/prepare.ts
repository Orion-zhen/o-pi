import { discoverAgents, type AgentDefinition } from "../../../context/resources/agents.ts";
import { formatModelReference } from "./model.ts";
import type { ParentModel, SubagentConfig } from "../types.ts";

export interface AgentSelectionContext {
	availableTools: ReadonlySet<string>;
	currentModel: ParentModel | undefined;
}

export function agentSettings(
	agent: AgentDefinition,
	config: SubagentConfig,
	availableTools: ReadonlySet<string>,
	parentModel: string | undefined,
) {
	return {
		model: agent.model ?? config.defaultModel ?? parentModel,
		tools: agent.tools.filter(tool => availableTools.has(tool)),
	};
}

export async function prepareAgent(name: string | undefined, config: SubagentConfig,
	{ availableTools, currentModel }: AgentSelectionContext) {
	const parentModel = formatModelReference(currentModel);
	if (name === undefined) return {
		profile: undefined, model: config.defaultModel ?? parentModel,
		tools: [...availableTools].filter(tool => tool !== "subagent"), warnings: [],
	};

	const { agents, warnings } = await discoverAgents();
	const agent = agents.find(candidate => candidate.name === name);
	if (!agent) {
		const available = agents.map(candidate => candidate.name).join(", ") || "none";
		throw new Error(`Unknown profile "${name}". Available profiles: ${available}.`);
	}
	const profile = { body: agent.body.trim(), projectContext: agent.projectContext };
	return { profile, ...agentSettings(agent, config, availableTools, parentModel), warnings };
}
