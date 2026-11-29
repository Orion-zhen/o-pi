import path from "node:path";
import { isNativeError } from "../filesystem/kernel/native-error.ts";
import { BoundedFileReadError } from "../filesystem/kernel/read-bounded-file.ts";
import { NodeNativeFileSystem } from "../filesystem/platform/node/native-filesystem.ts";
import { readProjectResourceText, type ProjectText } from "../project-resources/text.ts";
import { findAncestorDirectory, projectAgentsDir } from "../project-resources/paths.ts";
import type { SubagentSource } from "./types.ts";

const fs = new NodeNativeFileSystem();

export async function* projectAgentFiles(cwd: string) {
	const dir = await findAncestorDirectory(cwd, projectAgentsDir);
	if (dir) yield* agentFiles(dir, "project");
}

export async function* agentFiles(dir: string, source: SubagentSource): AsyncGenerator<ProjectText | string> {
	let entries, root = dir;
	try {
		if (source === "project") root = await fs.realpath(dir);
		entries = await fs.readdir(root);
	} catch (error) {
		if (isNativeError(error, "not-found")) return;
		if (!isAgentPathError(error)) throw error;
		yield `Cannot read agents directory: ${dir}: ${message(error)}`;
		return;
	}
	for (const entry of entries) {
		if (!entry.name.endsWith(".md") || (entry.kind !== "file" && entry.kind !== "symlink")) continue;
		const file = path.join(dir, entry.name);
		try {
			if (source === "project") {
				const real = await fs.realpath(path.join(root, entry.name));
				if (!real.startsWith(root + path.sep)) {
					yield `Project agent rejected outside project .pi/agents: ${file}`;
					continue;
				}
				yield { path: file, content: await readProjectResourceText(real) };
			} else yield { path: file, content: new TextDecoder().decode(await fs.read(file)) };
		} catch (error) {
			if (!(error instanceof BoundedFileReadError) && !isAgentPathError(error)) throw error;
			yield `${file}: ${message(error)}`;
		}
	}
}

function isAgentPathError(error: unknown): boolean {
	const codes = ["not-found", "not-directory", "is-directory", "access-denied", "invalid-path", "changed"] as const;
	return codes.some(code => isNativeError(error, code));
}

function message(error: unknown) { return error instanceof Error ? error.message : String(error); }
