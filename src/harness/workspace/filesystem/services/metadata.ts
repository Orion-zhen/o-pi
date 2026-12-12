import type { FileSnapshot, MetadataOperations } from "../contracts/metadata.ts";
import type { FileRef } from "../contracts/path.ts";
import { fsFailure, fsSuccess, type FsOperationContext, type FsResult } from "../contracts/result.ts";
import { mapNativeError } from "../kernel/native-error.ts";
import type { WorkspaceNamespace } from "../kernel/namespace.ts";
import type { NativeFileSystem } from "../contracts/native.ts";
import { nativeIdentity } from "./ref.ts";

export class WorkspaceMetadataService implements MetadataOperations {
	constructor(
		private readonly native: NativeFileSystem,
		private readonly bridge: WorkspaceNamespace,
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
}
