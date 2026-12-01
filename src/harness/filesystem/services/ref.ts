import type { ExistingRef } from "../contracts/path.ts";
import { fsFailure, fsSuccess, type FsResult } from "../contracts/result.ts";
import type { NativePathIdentity, WorkspaceNamespace } from "../kernel/namespace.ts";

export function nativeIdentity(
	bridge: WorkspaceNamespace,
	ref: ExistingRef,
): FsResult<NativePathIdentity> {
	const identity = bridge.getNativeIdentity(ref);
	if (identity !== undefined) return fsSuccess(identity);
	return fsFailure({ code: "invalid-path", message: "Path reference does not belong to this filesystem.", path: ref.displayPath });
}
