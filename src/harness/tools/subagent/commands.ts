import { discoverAgents, type AgentDefinition } from "../../context/resources/agents.ts";
import { agentSettings } from "./profiles/prepare.ts";
import { loadSubagentConfig } from "./config.ts";
import { formatModelReference } from "./profiles/model.ts";
import type { ParentModel, SubagentConfig } from "./types.ts";

export async function queryAgentsSummary(
	port: { getAllTools(): { name: string }[] },
	model: ParentModel | undefined,
): Promise<string> {
	const [config, { agents, warnings }] = await Promise.all([loadSubagentConfig(), discoverAgents()]);
	const summary = formatAgents(agents, config, port.getAllTools().map(tool => tool.name), formatModelReference(model));
	return [summary, ...warnings].join("\n");
}

function formatAgents(
	agents: AgentDefinition[],
	config: SubagentConfig,
	registeredTools: string[],
	parentModel: string | undefined,
): string {
	if (agents.length === 0) return "No named profiles. Omit profile when calling subagent.";
	const registered = new Set(registeredTools);
	return agents
		.map((agent) => {
			const { tools, model } = agentSettings(agent, registered, config.defaultModel ?? parentModel);
			return [
				`${agent.name} - ${agent.description}`,
				`  file: ${agent.filePath}`,
				`  model: ${model ?? "(unavailable)"}`,
				`  tools: ${tools.length > 0 ? tools.join(", ") : "(none)"}`,
			].join("\n");
		})
		.join("\n\n");
}
