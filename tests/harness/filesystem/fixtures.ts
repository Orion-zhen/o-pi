import { homedir } from "node:os";
import path from "node:path";
import { expect } from "vitest";

import type { ByteContent, LineScan, ReadOptions, TextContent } from "../../../src/harness/filesystem/contracts/content.ts";
import type { DirectoryRef, ExistingRef, FileRef } from "../../../src/harness/filesystem/contracts/path.ts";
import type { FsResult } from "../../../src/harness/filesystem/contracts/result.ts";
import type { VisibilityPolicy } from "../../../src/harness/filesystem/contracts/visibility.ts";
import { createWorkspaceNamespace, type WorkspaceNamespaceKernel } from "../../../src/harness/filesystem/kernel/namespace.ts";
import type { NativeFileSystem } from "../../../src/harness/filesystem/contracts/native.ts";
import { NodeNativeFileSystem } from "../../../src/harness/filesystem/platform/node/native-filesystem.ts";
import type { WorkspaceFileSystem } from "../../../src/harness/filesystem/contracts/workspace.ts";
import { WorkspaceContentService } from "../../../src/harness/filesystem/services/content.ts";
import { WorkspaceDiscoveryService } from "../../../src/harness/filesystem/services/discovery.ts";
import { WorkspaceMetadataService } from "../../../src/harness/filesystem/services/metadata.ts";
import { createVisibilityPolicy } from "./policy-fixture.ts";
import { WorkspaceVisibilityService } from "../../../src/harness/filesystem/services/visibility/service.ts";

export interface OpenedReadonly {
	readonly namespace: WorkspaceNamespaceKernel;
	readonly services: Pick<WorkspaceFileSystem, "metadata" | "content" | "visibility" | "discovery">;
	resolveExisting(input: string): Promise<ExistingRef>;
	resolveFile(input: string): Promise<FileRef>;
	resolveDirectory(input: string): Promise<DirectoryRef>;
	readBytes(input: string, options?: ReadOptions): Promise<FsResult<ByteContent>>;
	readText(input: string, options?: ReadOptions): Promise<FsResult<TextContent>>;
	scanLines(input: string, options?: ReadOptions): Promise<FsResult<LineScan>>;
}

export async function openReadonly(
	workspace: string,
	options: {
		readonly native?: NativeFileSystem;
		readonly blockedPaths?: readonly string[];
		readonly homeDirectory?: string;
		readonly policy?: VisibilityPolicy;
		readonly ownerSignal?: AbortSignal;
	} = {},
): Promise<OpenedReadonly> {
	const native = options.native ?? new NodeNativeFileSystem();
	const context = { signal: options.ownerSignal ?? new AbortController().signal };
	const namespace = expectFsOk(await createWorkspaceNamespace({
		workspaceRoot: workspace,
		pathApi: path, homeDirectory: options.homeDirectory ?? homedir(),
		blockedPaths: options.blockedPaths ?? [],
		native,
		context,
	}));
	const visibility = await new WorkspaceVisibilityService(native, process.platform, path).createOperations(
		workspace,
		options.policy ?? createVisibilityPolicy({ ignore: { builtinProfile: "none" } }),
		namespace,
		context,
	);
	const metadata = new WorkspaceMetadataService(native, namespace.bridge, visibility, context);
	const services = {
		metadata,
		content: new WorkspaceContentService(native, namespace.bridge, context),
		visibility,
		discovery: new WorkspaceDiscoveryService({ native, namespace, visibility, context }, metadata),
	};
	return {
		namespace,
		services,
		resolveExisting: async (input) => expectFsOk(await namespace.paths.resolveExisting(input, { expected: "any", followFinalSymlink: true })),
		resolveFile: (input) => resolveFile(namespace, input),
		resolveDirectory: (input) => resolveDirectory(namespace, input),
		async readBytes(input, readOptions = {}) {
			return await services.content.readBytes(await resolveFile(namespace, input), readOptions);
		},
		async readText(input, readOptions = {}) {
			return await services.content.readText(await resolveFile(namespace, input), readOptions);
		},
		async scanLines(input, readOptions = {}) {
			return await services.content.scanLines(await resolveFile(namespace, input), readOptions);
		},
	};
}

export async function resolveFile(namespace: WorkspaceNamespaceKernel, input: string): Promise<FileRef> {
	const ref = expectFsOk(await namespace.paths.resolveExisting(input, { expected: "file", followFinalSymlink: true }));
	return ref;
}

export async function resolveDirectory(namespace: WorkspaceNamespaceKernel, input: string): Promise<DirectoryRef> {
	const ref = expectFsOk(await namespace.paths.resolveExisting(input, { expected: "directory", followFinalSymlink: true }));
	return ref;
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

export function buildTextBytes(text: string, hasBom: boolean): Uint8Array {
	return textBytes(hasBom ? `\uFEFF${text}` : text);
}
