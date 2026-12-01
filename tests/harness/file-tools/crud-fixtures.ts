import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import type { EditParams } from "../../../src/harness/file-tools/edit/types.ts";
import type { ReadParams } from "../../../src/harness/file-tools/read/types.ts";
import type { WriteParams } from "../../../src/harness/file-tools/write/types.ts";
import { LocalFileTools } from "../../../src/harness/file-tools/pi/local-tools.ts";
import { previewEditWorkspace } from "../../../src/harness/file-tools/pi/preview-edit.ts";
import { executeFile } from "../../helpers/file-invocation.ts";
import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";

export function createCrudTestContext() {
	const workspace = useTempDir("o-pi-crud-workspace-");
	const outside = useTempDir("o-pi-crud-outside-");
	preserveEnv("PI_FILE_TOOLS_CONFIG");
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
		preview: (params: EditParams) => previewEditWorkspace(workspace.path, params),
		async useConfig(config: Record<string, unknown>) {
			const file = path.join(outside.path, "file-tools.jsonc");
			await writeFile(file, JSON.stringify(config));
			process.env.PI_FILE_TOOLS_CONFIG = file;
		},
	};
}
