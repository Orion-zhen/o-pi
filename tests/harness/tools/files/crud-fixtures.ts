import { readFile } from "node:fs/promises";
import type { EditParams } from "../../../../src/harness/tools/files/edit/types.ts";
import type { FindParams } from "../../../../src/harness/tools/files/find/types.ts";
import type { ReadParams } from "../../../../src/harness/tools/files/read/types.ts";
import type { WriteParams } from "../../../../src/harness/tools/files/write/types.ts";
import type { LspFileOperations } from "../../../../src/harness/workspace/lsp/file-operations.ts";
import { executeFile } from "../../../helpers/file-invocation.ts";
import { useFileWorkspace } from "./workspace-fixtures.ts";

export function createCrudTestContext(name = "crud", lsp?: LspFileOperations) {
	const { invocation, ...workspace } = useFileWorkspace(name, lsp);
	const read = (params: ReadParams, signal?: AbortSignal) => executeFile(["read", params], { ...invocation(), ...(signal && { signal }) });
	return {
		...workspace, read,
		get workspace() { return workspace.file(); },
		get outside() { return workspace.external(); },
		text: (path: string) => readFile(workspace.file(path), "utf8"),
		async seedRead(path: string, content: string | Buffer, range: Omit<ReadParams, "path"> = {}) {
			await workspace.seed(path, content);
			return read({ path, ...range });
		},
		find: (params: FindParams) => executeFile(["find", params], invocation()),
		write: (params: WriteParams) => executeFile(["write", params], invocation()),
		edit: (params: EditParams) => executeFile(["edit", params], invocation()),
	};
}
