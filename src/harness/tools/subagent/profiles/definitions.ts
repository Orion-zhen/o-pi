import path from "node:path";
import { isNativeError } from "../../../workspace/filesystem/kernel/native-error.ts";
import { NodeNativeFileSystem } from "../../../workspace/filesystem/platform/node/native-filesystem.ts";

const fs = new NodeNativeFileSystem();

export async function* agentFiles(dir: string) {
	let entries;
	try {
		entries = await fs.readdir(dir);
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
			yield { path: file, content: new TextDecoder().decode(await fs.read(file)) };
		} catch (error) {
			if (!isAgentPathError(error)) throw error;
			yield `${file}: ${message(error)}`;
		}
	}
}

function isAgentPathError(error: unknown): boolean {
	const codes = ["not-found", "not-directory", "is-directory", "access-denied", "invalid-path", "changed"] as const;
	return codes.some(code => isNativeError(error, code));
}

function message(error: unknown) { return error instanceof Error ? error.message : String(error); }
