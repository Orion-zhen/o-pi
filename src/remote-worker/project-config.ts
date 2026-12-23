import { realpath } from "node:fs/promises";
import { CONFIG_DEFINITIONS, findNearestProjectConfigPath, isNotFound } from "../harness/config/loader.ts";
import { readProjectResource } from "../harness/workspace/resources/text.ts";
import type { Reply } from "./reply.ts";

const definitions = Object.values(CONFIG_DEFINITIONS);

export async function sendProjectConfig(root: string, name: string, { output }: Reply) {
	const definition = definitions.find(d => d.fileName === name);
	if (!definition?.project) throw new Error(`Unknown project config: ${name}`);
	const file = findNearestProjectConfigPath(root, definition);
	if (!file) return;
	let resolved: string;
	try { resolved = await realpath(file); }
	catch (error) {
		if (isNotFound(error)) return;
		throw error;
	}
	const { bytes } = await readProjectResource(resolved);
	await output(bytes);
	return file;
}
