import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";

import { fsValue } from "../../../../src/harness/workspace/filesystem/contracts/result.ts";
import { FileSystemRuntime } from "../../../../src/harness/workspace/filesystem/runtime.ts";
import { fileConfig } from "../../../helpers/file-config.ts";
import { useTempDir } from "../../../helpers/lifecycle.ts";

export function useMutationFixture(prefix: string) {
	const temp = useTempDir(prefix);
	let runtime: FileSystemRuntime;
	beforeEach(() => { runtime = new FileSystemRuntime(); });
	afterEach(() => runtime.dispose());

	async function openMutation(input: string, initial?: string) {
		const cwd = temp.path;
		if (initial !== undefined) await writeFile(path.join(cwd, input), initial);
		const { filesystem, dispose } = fsValue(await runtime.open({ cwd, policy: (await fileConfig(cwd)).filesystem }));
		const target = fsValue(await filesystem.paths.resolveTarget(input));
		return {
			dispose,
			run: (prepare: () => string | Promise<string>) => filesystem.mutations.run(target,
				{ createParents: false, maxBytes: 1024 }, async () => ({ bytes: Buffer.from(await prepare()), prepared: undefined })),
		};
	}

	return { get workspace() { return temp.path; }, openMutation, shutdown: () => runtime.dispose() };
}
