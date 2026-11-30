import { realpath } from "node:fs/promises";
import { CONFIG_DEFINITIONS, projectAgentConfigPath, isNotFound } from "../harness/config/loader.ts";
import { readProjectResource } from "../harness/project-resources/text.ts";
import type { Reply } from "./stdio.ts";

const definitions = Object.values(CONFIG_DEFINITIONS);

export async function sendProjectConfig(root: string, name: string, { output }: Reply) {
	const definition = definitions.find(d => d.fileName === name);
	const file = definition && projectAgentConfigPath(root, definition);
	if (!file) return;
	try {
		const { bytes } = await readProjectResource(await realpath(file));
		await output(bytes);
		return file;
	} catch (error) { if (!isNotFound(error)) throw error; }
}
