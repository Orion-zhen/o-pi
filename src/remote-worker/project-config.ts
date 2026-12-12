import { realpath } from "node:fs/promises";
import { CONFIG_DEFINITIONS, projectAgentConfigPath, isNotFound } from "../harness/workspace/config/loader.ts";
import { readProjectResource } from "../harness/workspace/resources/text.ts";
import type { Reply } from "./reply.ts";

const definitions = Object.values(CONFIG_DEFINITIONS);

export async function sendProjectConfig(root: string, name: string, { output }: Reply) {
	const definition = definitions.find(d => d.fileName === name);
	if (!definition?.project) throw new Error(`Unknown project config: ${name}`);
	const file = projectAgentConfigPath(root, definition);
	if (!file) return;
	let bytes: Buffer;
	try { bytes = (await readProjectResource(await realpath(file))).bytes; }
	catch (error) {
		if (isNotFound(error)) return;
		throw error;
	}
	await output(bytes);
	return file;
}
