import { writeFile } from "node:fs/promises";
import { afterEach, beforeEach } from "vitest";
import type { EditParams } from "../../../../src/harness/tools/files/edit/types.ts";
import type { ReadParams } from "../../../../src/harness/tools/files/read/types.ts";
import type { WriteParams } from "../../../../src/harness/tools/files/write/types.ts";
import { LocalFileTools } from "../../../../src/harness/tools/files/workspace/local-tools.ts";
import { executeFile } from "../../../helpers/file-invocation.ts";
import { useTestConfigs, useTempDir } from "../../../helpers/lifecycle.ts";

export function createCrudTestContext() {
	const workspace = useTempDir("o-pi-crud-workspace-");
	const outside = useTempDir("o-pi-crud-outside-");
	const configFile = useTestConfigs();
	let host: LocalFileTools;
	beforeEach(() => { host = new LocalFileTools(); });
	afterEach(() => host.dispose());
	const invocation = () => ({ host, cwd: workspace.path, sessionId: "crud" });
	return {
		get workspace() { return workspace.path; },
		get outside() { return outside.path; },
		read: (params: ReadParams, signal?: AbortSignal) => executeFile(["read", params], { ...invocation(), ...(signal && { signal }) }),
		write: (params: WriteParams) => executeFile(["write", params], invocation()),
		edit: (params: EditParams) => executeFile(["edit", params], invocation()),
		async useConfig(config: Record<string, unknown>) {
			const file = configFile("file-tools");
			await writeFile(file, JSON.stringify(config));
		},
	};
}
