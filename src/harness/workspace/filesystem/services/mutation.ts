import path from "node:path";
import type {
	CommittedMutation,
	MutationOperations,
	MutationOptions,
	MutationReceipt,
	MutationSnapshot,
	PreparedMutation,
} from "../contracts/mutation.ts";
import type { TargetRef } from "../contracts/path.ts";
import { FileSystemError, fsValue } from "../contracts/result.ts";
import { isNativeError, mapNativeError } from "../kernel/native-error.ts";
import type { ResolvedTargetPath, WorkspaceNamespace } from "../kernel/namespace.ts";
import type { NativeMetadata } from "../contracts/native.ts";
import type { MutationQueue } from "../platform/node/mutation-queue.ts";
import { readStableFile } from "./content.ts";
import { contentHash } from "./text.ts";

type PreparedTarget = ResolvedTargetPath & { readonly parentMetadata?: NativeMetadata };

interface SnapshotState {
	readonly snapshot: MutationSnapshot;
	readonly metadata?: NativeMetadata;
}

type PrepareMutation<T> = (snapshot: MutationSnapshot) => Promise<PreparedMutation<T>>;
const MAX_CANONICAL_KEY_ATTEMPTS = 4;

/** 按规范目标串行提交，准备与提交前都重新验证路径和快照。 */
export class WorkspaceMutationService implements MutationOperations {
	constructor(
		private readonly namespace: WorkspaceNamespace,
		private readonly queue: MutationQueue,
		/** 成功提交后、释放目标队列前记录版本。 */
		private readonly onCommitted: (receipt: MutationReceipt) => void,
	) {}

	async run<T>(target: TargetRef, options: MutationOptions, prepare: PrepareMutation<T>): Promise<CommittedMutation<T>> {
		const initialIdentity = this.namespace.getNativeIdentity(target);
		if (initialIdentity === undefined) {
			throw new FileSystemError({ code: "invalid-path", message: "Mutation target does not belong to this filesystem.", path: target.displayPath });
		}
		let queueKey = initialIdentity.canonicalPath;
		try {
			for (let attempt = 0; attempt < MAX_CANONICAL_KEY_ATTEMPTS; attempt += 1) {
				const result = await this.queue.run(queueKey, this.namespace.context.signal, async () => {
					const current = await this.prepareTarget(initialIdentity.namespacePath, queueKey, options.createParents);
					if (path.relative(current.identity.canonicalPath, queueKey) !== "") return { requeue: current.identity.canonicalPath };
					return this.runLocked(current, options, prepare);
				});
				if (!("requeue" in result)) return result;
				queueKey = result.requeue;
			}
			throw new FileSystemError({
				code: "changed-during-read", message: "Mutation target could not be stabilized before locking.",
				path: target.displayPath, details: { expected: "stable-target", actual: "changing-target" },
			});
		} catch (error) {
			const { signal } = this.namespace.context;
			if (signal.aborted && error === signal.reason) throw aborted(target.displayPath);
			throw error;
		}
	}

	private async runLocked<T>(
		current: PreparedTarget,
		options: MutationOptions,
		prepare: PrepareMutation<T>,
	): Promise<CommittedMutation<T>> {
		const context = this.namespace.context;
		const parent = current.parentMetadata ?? await this.readParentMetadata(current);
		const { snapshot, metadata } = await this.readSnapshot(current, options.maxBytes);
		this.checkAborted(current.target.displayPath);
		const prepared = await prepare(snapshot);
		if (prepared.bytes.byteLength > options.maxBytes) {
			throw new FileSystemError({
				code: "too-large", message: "File exceeds the configured byte limit.", path: current.target.displayPath,
				details: { limit: options.maxBytes, size: prepared.bytes.byteLength },
			});
		}
		const bytes = prepared.bytes.slice();
		this.checkAborted(current.target.displayPath);
		try {
			await this.namespace.native.atomicReplace(current.identity.nativePath, bytes, {
				...context,
				...(metadata === undefined ? {} : { mode: metadata.mode }),
				beforeCommit: () => this.validateBeforeCommit(options, current, parent, snapshot),
			});
		} catch (error) {
			if (error instanceof FileSystemError) throw error;
			const mapped = mapNativeError(error, current.target.displayPath);
			throw new FileSystemError(mapped.code === "aborted" ? mapped : { ...mapped, code: "write-failed", message: "File could not be written." });
		}
		const receipt: MutationReceipt = {
			hash: contentHash(bytes), sizeBytes: bytes.byteLength, target: snapshot.target, created: !snapshot.exists,
			...(snapshot.exists ? { before: { hash: snapshot.hash, sizeBytes: snapshot.sizeBytes } } : {}),
		};
		this.onCommitted(receipt);
		return { receipt, prepared: prepared.prepared };
	}

	private async validateBeforeCommit(
		options: MutationOptions,
		current: PreparedTarget,
		parentBefore: NativeMetadata,
		snapshot: MutationSnapshot,
	): Promise<void> {
		this.checkAborted(current.target.displayPath);
		const finalTarget = fsValue(await this.namespace.resolveTargetPath(current.identity.namespacePath));
		if (path.relative(finalTarget.identity.canonicalPath, current.identity.canonicalPath) !== "") {
			throw changed(current.target.displayPath, snapshot, undefined);
		}
		const live = await this.readSnapshot(finalTarget, options.maxBytes);
		if (!sameSnapshot(snapshot, live.snapshot)) throw changed(current.target.displayPath, snapshot, live.snapshot);
		const parentAfter = await this.readParentMetadata(finalTarget);
		if (parentBefore.identity !== parentAfter.identity) {
			throw changed(current.target.displayPath, snapshot, undefined);
		}
		this.checkAborted(current.target.displayPath);
	}

	private async prepareTarget(lexicalPath: string, queueKey: string, createParents: boolean): Promise<PreparedTarget> {
		const context = this.namespace.context;
		const prepared = fsValue(await this.namespace.resolveTargetPath(lexicalPath));
		if (!createParents || prepared.existing || path.relative(prepared.identity.canonicalPath, queueKey) !== "") return prepared;
		const parentPath = path.dirname(prepared.identity.nativePath);
		try {
			const parentMetadata = await this.namespace.native.lstat(parentPath, context);
			if (parentMetadata.kind === "directory") return { ...prepared, parentMetadata };
		} catch (error) {
			if (!isNativeError(error, "not-found")) throw new FileSystemError(mapNativeError(error, prepared.target.displayPath));
		}
		try {
			await this.namespace.native.mkdirParents(parentPath, context);
		} catch (error) {
			throw new FileSystemError(mapNativeError(error, prepared.target.displayPath));
		}
		return fsValue(await this.namespace.resolveTargetPath(lexicalPath));
	}

	private async readParentMetadata({ identity, target: { displayPath } }: ResolvedTargetPath): Promise<NativeMetadata> {
		const parentPath = path.dirname(identity.nativePath);
		let metadata: NativeMetadata;
		try {
			metadata = await this.namespace.native.lstat(parentPath, this.namespace.context);
		} catch (error) {
			throw new FileSystemError(mapNativeError(error, displayPath));
		}
		if (metadata.kind !== "directory") {
			throw new FileSystemError({ code: "not-directory", message: "Writable parent is not a directory.", path: displayPath });
		}
		return metadata;
	}

	private async readSnapshot({ target, existing }: ResolvedTargetPath, maxBytes: number): Promise<SnapshotState> {
		if (!existing) return { snapshot: { target, exists: false } };
		if (existing.kind !== "file") {
			throw new FileSystemError({ code: "not-file", message: "Mutation target is not a regular file.", path: target.displayPath });
		}
		const { bytes, metadata } = fsValue(await readStableFile(this.namespace, existing, { maxBytes }));
		return { snapshot: { target, exists: true, bytes, hash: contentHash(bytes), sizeBytes: bytes.byteLength }, metadata };
	}

	private checkAborted(path: string): void {
		if (this.namespace.context.signal.aborted) throw aborted(path);
	}
}

function sameSnapshot(left: MutationSnapshot, right: MutationSnapshot): boolean {
	if (!left.exists || !right.exists) return left.exists === right.exists;
	return left.hash === right.hash && left.sizeBytes === right.sizeBytes;
}

function aborted(path: string): FileSystemError {
	return new FileSystemError({ code: "aborted", message: "Mutation was aborted.", path });
}

function changed(path: string, expected: MutationSnapshot, actual: MutationSnapshot | undefined): FileSystemError {
	return new FileSystemError({
		code: "changed-during-read", message: "Mutation target changed before commit.", path,
		details: {
			expected: expected.exists ? expected.hash : "missing",
			actual: actual === undefined ? "different-target" : actual.exists ? actual.hash : "missing",
		},
	});
}
