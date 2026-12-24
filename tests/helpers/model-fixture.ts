import { writeConfigs } from "./configs.ts";
import { writeFile } from "node:fs/promises";
import path from "node:path";

/** 共享模型连接默认值；用例只声明与被测行为有关的差异。 */
export async function configureModel(agentDir: string, baseUrl: string, provider: string, options: {
	name?: string;
	reasoning?: boolean;
	images?: boolean;
	apiKey?: string;
	settings?: Record<string, unknown>;
} = {}): Promise<void> {
	await writeConfigs(agentDir, {
		resources: { default_project_trust: "never" },
		model: { default_provider: provider, default_model: "test", retry: { enabled: false }, default_thinking_level: options.settings?.default_thinking_level },
		session: { compaction: { enabled: false } },
		tools: { default_tools: options.settings?.default_tools },
	});
	await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { [provider]: {
		api: "openai-completions", baseUrl, apiKey: options.apiKey ?? "fixture",
		models: [{ id: "test", name: options.name ?? "Test", reasoning: options.reasoning, input: options.images ? ["text", "image"] : ["text"],
			contextWindow: 128000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
	} } }), { mode: 0o600 });
}
