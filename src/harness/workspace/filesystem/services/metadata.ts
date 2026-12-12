import type { DirectoryEntry, FileSnapshot, MetadataOperations } from "../contracts/metadata.ts";
import type { DirectoryRef, FileRef } from "../contracts/path.ts";
import { fsFailure, fsSuccess, type FsOperationContext, type FsResult } from "../contracts/result.ts";
import { mapNativeError } from "../kernel/native-error.ts";
import type { WorkspaceNamespace } from "../kernel/namespace.ts";
import type { NativeFileSystem } from "../contracts/native.ts";
import type { VisibilityOperations } from "../contracts/visibility.ts";
import { DIRECTORY_ENTRY_CONCURRENCY } from "./concurrency.ts";
import { nativeIdentity } from "./ref.ts";

/** Metadata and non-recursive enumeration over guarded refs. */
export class WorkspaceMetadataService implements MetadataOperations {
	constructor(
		private readonly native: NativeFileSystem,
		private readonly bridge: WorkspaceNamespace,
		private readonly visibility: VisibilityOperations,
		private readonly context: FsOperationContext,
	) {}

	async stat(ref: FileRef): Promise<FsResult<FileSnapshot>> {
		const identity = nativeIdentity(this.bridge, ref);
		if (!identity.ok) return identity;
		try {
			const metadata = await this.native.stat(identity.value.nativePath, this.context);
			if (metadata.kind !== "file") {
				return fsFailure({ code: "not-file", message: "Path is not a regular file.", path: ref.displayPath });
			}
			return fsSuccess(metadata);
		} catch (error) {
			return fsFailure(mapNativeError(error, ref.displayPath));
		}
	}

	async list(directory: DirectoryRef): Promise<FsResult<readonly DirectoryEntry[]>> {
		const context = this.context;
		const identity = nativeIdentity(this.bridge, directory);
		if (!identity.ok) return identity;
		let nativeEntries;
		try {
			nativeEntries = await this.native.readdir(identity.value.nativePath, context);
		} catch (error) {
			return fsFailure(mapNativeError(error, directory.displayPath));
		}
		const preparedVisibility = await this.visibility.prepareDirectory(directory, nativeEntries);
		if (!preparedVisibility.ok) return preparedVisibility;

		const entries: DirectoryEntry[] = [];
		for (let start = 0; start < nativeEntries.length; start += DIRECTORY_ENTRY_CONCURRENCY) {
			const batch = nativeEntries.slice(start, start + DIRECTORY_ENTRY_CONCURRENCY);
			const children = await Promise.all(batch.map(async (entry) => ({
				entry,
				resolved: await this.bridge.resolveChild(directory, entry.name),
			})));
			for (const { entry: nativeEntry, resolved: child } of children) {
				if (!child.ok) {
					if (child.error.code === "aborted") return child;
					// Blocked, raced, or inaccessible children are not exposed by directory listing.
					continue;
				}
				const ref = child.value.ref;
				let linkTarget: string | undefined;
				if (ref.kind === "symlink") {
					try {
						linkTarget = await this.native.readlink(child.value.identity.lexicalPath, context);
					} catch (error) {
						const mapped = mapNativeError(error, ref.displayPath);
						if (mapped.code === "aborted") return fsFailure(mapped);
					}
				}
				entries.push({ ref, name: nativeEntry.name, ...(linkTarget === undefined ? {} : { linkTarget }) });
			}
		}
		return fsSuccess(entries);
	}
}
