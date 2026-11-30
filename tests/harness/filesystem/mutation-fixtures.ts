import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, onTestFinished } from "vitest";

import type {
	CommittedMutation,
	MutationSnapshot,
	PreparedMutation,
} from "../../../src/harness/filesystem/contracts/mutation.ts";
import type { TargetRef } from "../../../src/harness/filesystem/contracts/path.ts";
import type { FilesystemPolicy } from "../../../src/harness/filesystem/contracts/policy.ts";
import { FileSystemRuntime, type WorkspaceFileSystemLease } from "../../../src/harness/filesystem/runtime.ts";
import type { NativeFileSystem } from "../../../src/harness/filesystem/contracts/native.ts";
import { createVisibilityPolicy } from "./policy-fixture.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";
import { expectFsOk } from "./fixtures.ts";

export const mutationOptions = { createParents: false, maxBytes: 1024 };

export function commitBytes(
	opened: WorkspaceFileSystemLease,
	target: TargetRef,
	bytes: Uint8Array,
): Promise<CommittedMutation<undefined>> {
	return opened.filesystem.mutations.run(target, mutationOptions, () => ({ bytes, prepared: undefined }));
}

type OpenMutationOptions = Readonly<{
	blockedPaths?: readonly string[];
	native?: NativeFileSystem;
	signal?: AbortSignal;
	initial?: string;
}>;

export function useMutationFixture(prefix: string) {
	const temp = useTempDir(prefix);
	let workspace: string;
	let runtime: FileSystemRuntime;

	beforeEach(async () => {
		workspace = path.join(temp.path, "workspace");
		await mkdir(workspace);
		runtime = new FileSystemRuntime();
	});
	afterEach(() => runtime.dispose());

	function policy(blockedPaths: readonly string[] = []): FilesystemPolicy {
		const visibility = createVisibilityPolicy();
		return { blockedPaths, visibility };
	}

	async function openRuntime(
		blockedPaths: readonly string[] = [],
		native?: NativeFileSystem,
		signal?: AbortSignal,
	): Promise<WorkspaceFileSystemLease> {
		const owner = native ? new FileSystemRuntime({ native }) : runtime;
		if (native) onTestFinished(() => owner.dispose());
		return expectFsOk(await owner.open({
			cwd: workspace,
			policy: policy(blockedPaths),
			...(signal === undefined ? {} : { context: { signal } }),
		}));
	}

	async function resolveTarget(opened: WorkspaceFileSystemLease, input: string): Promise<TargetRef> {
		return expectFsOk(await opened.filesystem.paths.resolveTarget(input));
	}

	async function openMutation(input: string, options: OpenMutationOptions = {}) {
		if (options.initial !== undefined) await writeFile(path.join(workspace, input), options.initial);
		const opened = await openRuntime(options.blockedPaths, options.native, options.signal);
		const target = await resolveTarget(opened, input);
		return {
			run<TPrepared>(
				transform: (snapshot: MutationSnapshot) => PreparedMutation<TPrepared> | Promise<PreparedMutation<TPrepared>>,
			) { return opened.filesystem.mutations.run(target, mutationOptions, transform); },
			commit: (bytes: Uint8Array) => commitBytes(opened, target, bytes),
		};
	}

	return {
		get root() { return temp.path; },
		get workspace() { return workspace; },
		get runtime() { return runtime; },
		openRuntime,
		resolveTarget,
		openMutation,
	};
}
