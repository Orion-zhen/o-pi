import { expect, onTestFinished } from "vitest";

import type { FsResult } from "../../../src/harness/filesystem/contracts/result.ts";
import type { VisibilityPolicy } from "../../../src/harness/filesystem/contracts/visibility.ts";
import { FileSystemRuntime } from "../../../src/harness/filesystem/runtime.ts";
import type { NativeFileSystem } from "../../../src/harness/filesystem/contracts/native.ts";
import { NodeNativeFileSystem } from "../../../src/harness/filesystem/platform/node/native-filesystem.ts";
import { createVisibilityPolicy } from "./policy-fixture.ts";

export type OpenedReadonly = Awaited<ReturnType<typeof openReadonly>>;

export async function openReadonly(
	workspace: string,
	options: {
		readonly native?: NativeFileSystem;
		readonly blockedPaths?: readonly string[];
		readonly policy?: VisibilityPolicy;
		readonly ownerSignal?: AbortSignal;
	} = {},
) {
	const runtime = new FileSystemRuntime(options.native && { native: options.native });
	onTestFinished(() => runtime.dispose());
	const { filesystem: services } = expectFsOk(await runtime.open({
		cwd: workspace,
		policy: { blockedPaths: options.blockedPaths ?? [], visibility: options.policy ?? createVisibilityPolicy() },
		...(options.ownerSignal && { context: { signal: options.ownerSignal } }),
	}));
	const resolveFile = async (input: string) => expectFsOk(await services.paths.resolveExisting(input, { expected: "file", followFinalSymlink: true }));
	const readOptions = { maxBytes: 1024 * 1024 };
	return {
		services, resolveFile,
		resolveExisting: async (input: string) => expectFsOk(await services.paths.resolveExisting(input, { expected: "any", followFinalSymlink: true })),
		readBytes: async (input: string) => services.content.readBytes(await resolveFile(input), readOptions),
		readText: async (input: string) => services.content.readText(await resolveFile(input), readOptions),
		async scanLines(input: string) {
			const file = await resolveFile(input);
			return services.content.scanLines(file, expectFsOk(await services.metadata.stat(file)));
		},
	};
}

export function expectFsOk<T>(result: FsResult<T>): T {
	expect(result).toMatchObject({ ok: true });
	if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
	return result.value;
}

export function overrideNativeFileSystem(
	overrides: Partial<NativeFileSystem>,
	base: NativeFileSystem = new NodeNativeFileSystem(),
): NativeFileSystem {
	return {
		lstat: overrides.lstat ?? ((pathname, options) => base.lstat(pathname, options)),
		stat: overrides.stat ?? ((pathname, options) => base.stat(pathname, options)),
		realpath: overrides.realpath ?? ((pathname, options) => base.realpath(pathname, options)),
		readdir: overrides.readdir ?? ((pathname, options) => base.readdir(pathname, options)),
		readlink: overrides.readlink ?? ((pathname, options) => base.readlink(pathname, options)),
		read: overrides.read ?? ((pathname, options) => base.read(pathname, options)),
		open: overrides.open ?? ((pathname, options) => base.open(pathname, options)),
		atomicReplace: overrides.atomicReplace ?? ((pathname, bytes, options) => base.atomicReplace(pathname, bytes, options)),
		mkdirParents: overrides.mkdirParents ?? ((pathname, options) => base.mkdirParents(pathname, options)),
	};
}

export async function collectAsync<T>(iterable: AsyncIterable<T>): Promise<T[]> {
	const values: T[] = [];
	for await (const value of iterable) values.push(value);
	return values;
}


export function textBytes(value: string): Uint8Array {
	return new TextEncoder().encode(value);
}
