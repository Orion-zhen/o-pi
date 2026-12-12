import path from "node:path";
import { getAgentDir } from "../../../platform/storage/agent-paths.ts";
import { readConfigText, replaceConfigFile } from "../../../workspace/config/file.ts";
import type { McpConfigDocument } from "../../presentation/config/mcp.ts";
import { parseMcpConfig, validateMcpConfig } from "../../presentation/config/mcp-validation.ts";

export async function readMcpConfig(): Promise<McpConfigDocument> {
	const file = path.join(getAgentDir(), "mcp.json");
	return { path: file, content: await readConfigText(file) };
}

export async function saveMcpConfig(original: string | null, content: string): Promise<void> {
	const errors = validateMcpConfig(parseMcpConfig(content));
	if (errors.length) throw new Error(errors.join("\n"));
	await replaceConfigFile(path.join(getAgentDir(), "mcp.json"), original, content);
}
