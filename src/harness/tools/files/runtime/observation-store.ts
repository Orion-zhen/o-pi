import type { ContentVersion } from "../../../workspace/filesystem/contracts/content.ts";
import type { AnyPathRef } from "../../../workspace/filesystem/contracts/path.ts";
import type { WorkspaceFileSystemLease } from "../../../workspace/filesystem/runtime.ts";

export interface ObservationEntry {
	readonly canonicalPath: string;
	readonly version: ContentVersion;
}

export interface FileObservations {
	beginRead(ref: AnyPathRef): (version: ContentVersion) => void;
	remember(ref: AnyPathRef, version: ContentVersion): void;
	get(ref: AnyPathRef): ContentVersion | undefined;
}

/** 按规范路径共享版本。读操作在取快照前领取序号，写操作在提交时领取序号。 */
export class ObservationStore {
	private readonly observations = new Map<string, ObservationEntry & { order: number }>();
	private order = 0;
	private disposed = false;

	constructor(private readonly platform: NodeJS.Platform) {}

	restore(initial: readonly ObservationEntry[]): void {
		for (const observation of initial) this.remember(observation.canonicalPath, observation.version, 0);
	}

	bind(lease: Pick<WorkspaceFileSystemLease, "nativeBridge" | "disposed">): FileObservations {
		const canonicalPath = (ref: AnyPathRef): string | undefined => this.disposed || lease.disposed
			? undefined
			: lease.nativeBridge.getNativeIdentity(ref)?.canonicalPath;
		const remember = (ref: AnyPathRef, version: ContentVersion, order: number) => {
			const path = canonicalPath(ref);
			if (path !== undefined) this.remember(path, version, order);
		};
		return {
			beginRead: (ref) => {
				const order = ++this.order;
				return (version) => remember(ref, version, order);
			},
			remember: (ref, version) => remember(ref, version, ++this.order),
			get: (ref) => {
				const path = canonicalPath(ref);
				const entry = path === undefined ? undefined : this.observations.get(this.canonicalKey(path));
				return entry === undefined ? undefined : copyVersion(entry.version);
			},
		};
	}

	entries(): readonly ObservationEntry[] {
		return [...this.observations.values()].map(({ canonicalPath, version }) => ({ canonicalPath, version }));
	}

	get size(): number {
		return this.observations.size;
	}

	dispose(): void {
		this.disposed = true;
		this.observations.clear();
	}

	private remember(canonicalPath: string, version: ContentVersion, order: number): void {
		const key = this.canonicalKey(canonicalPath);
		const current = this.observations.get(key);
		if (current && current.order > order) return;
		this.observations.set(key, { canonicalPath, version: copyVersion(version), order });
	}

	private canonicalKey(canonicalPath: string): string {
		return this.platform === "win32" ? canonicalPath.toLocaleLowerCase() : canonicalPath;
	}
}

function copyVersion(version: ContentVersion): ContentVersion {
	return { hash: version.hash, sizeBytes: version.sizeBytes };
}
