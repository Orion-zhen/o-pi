import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import type { GrepParams } from "../../../../src/harness/tools/files/grep/types.ts";
import { LocalFileTools } from "../../../../src/harness/tools/files/workspace/local-tools.ts";
import type { LspFileOperations } from "../../../../src/harness/workspace/lsp/file-operations.ts";
import { executeFile } from "../../../helpers/file-invocation.ts";
import { useTestConfigs, useTempDir } from "../../../helpers/lifecycle.ts";

export function useFileWorkspace(name: string, lsp?: LspFileOperations) {
	const configFile = useTestConfigs();
	const workspace = useTempDir(`o-pi-${name}-workspace-`);
	const outside = useTempDir(`o-pi-${name}-outside-`);
	const file = (...parts: string[]) => path.join(workspace.path, ...parts);
	const external = (...parts: string[]) => path.join(outside.path, ...parts);

	async function seed(relative: string, content: string | Buffer = "") {
		const target = file(relative);
		const directory = path.dirname(target);
		if (directory !== workspace.path) await mkdir(directory, { recursive: true });
		await writeFile(target, content);
		return target;
	}

	const useConfig = (config: Record<string, unknown>) => writeFile(configFile("file-tools"), JSON.stringify(config));
	let host: LocalFileTools;
	beforeEach(() => { host = new LocalFileTools(lsp); });
	afterEach(() => host.dispose());
	const invocation = () => ({ host, cwd: workspace.path });
	const search = (params: GrepParams, signal?: AbortSignal) => executeFile(["grep", params], { ...invocation(), ...(signal && { signal }) });
	return { file, external, seed, configFile, useConfig, invocation, search };
}
