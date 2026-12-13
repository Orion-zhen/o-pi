import { sameFileSnapshot, type TextContent } from "../../../../workspace/filesystem/contracts/content.ts";
import type { WorkspaceFileSystem } from "../../../../workspace/filesystem/contracts/workspace.ts";
import type { ScopedFile } from "./inventory.ts";

interface CacheLimits {
	readonly bytes: number;
	readonly entries: number;
}

export interface GrepContentCacheLease {
	get(file: ScopedFile): Promise<TextContent | undefined>;
	set(file: ScopedFile, content: TextContent): void;
	dispose(): void;
}

/** 跨 grep invocation 复用已稳定读取的正文；命中仍按当前路径和 snapshot 复验。 */
export class GrepContentCache {
	private readonly entries = new Map<string, TextContent>();
	private readonly active = new Set<CacheLimits>();
	private capacity: CacheLimits = { bytes: 0, entries: 0 };
	private latest = this.capacity;
	private usedBytes = 0;

	acquire(filesystem: WorkspaceFileSystem, signal: AbortSignal, bytes: number, entries: number): GrepContentCacheLease {
		const limits = { bytes, entries };
		this.latest = limits;
		this.active.add(limits);
		this.resize();
		return {
			get: file => this.active.has(limits) ? this.get(file, filesystem, signal) : Promise.resolve(undefined),
			set: (file, content) => {
				if (this.active.has(limits)) this.set(file, filesystem, content);
			},
			dispose: () => { if (this.active.delete(limits)) this.resize(); },
		};
	}

	dispose(): void {
		this.active.clear();
		this.entries.clear();
		this.usedBytes = 0;
	}

	private async get(file: ScopedFile, filesystem: WorkspaceFileSystem, signal: AbortSignal): Promise<TextContent | undefined> {
		if (!this.capacity.bytes || !this.capacity.entries) return;
		const key = cacheKey(file, filesystem);
		const cached = this.entries.get(key);
		if (cached === undefined) return undefined;

		const resolved = await filesystem.paths.resolveExisting(file.path, {
			expected: "file",
			followFinalSymlink: false,
		});
		const metadata = resolved.ok ? await filesystem.content.stat(resolved.value) : resolved;
		if (!metadata.ok) {
			if (metadata.error.code !== "aborted") this.delete(key, cached);
			return undefined;
		}
		if (signal.aborted) return;
		if (!sameFileSnapshot(file.snapshot, metadata.value)) {
			this.delete(key, cached);
			return undefined;
		}
		// 其他 lease 的缩容或 owner dispose 可在 metadata I/O 期间触发淘汰。
		if (this.entries.get(key) !== cached || !this.capacity.bytes) return;
		this.entries.delete(key);
		this.entries.set(key, cached);
		return cached;
	}

	private set(file: ScopedFile, filesystem: WorkspaceFileSystem, content: TextContent): void {
		if (!this.capacity.bytes || !this.capacity.entries || content.sizeBytes > this.capacity.bytes) return;
		const key = cacheKey(file, filesystem);
		const current = this.entries.get(key);
		if (current !== undefined) this.delete(key, current);
		this.entries.set(key, content);
		this.usedBytes += content.sizeBytes;
		this.evictOverflow();
	}

	// 并发查询共用最小上限。空闲时按最后一次调用的配置保留缓存。
	private resize(): void {
		const limits = this.active.size ? [...this.active] : [this.latest];
		this.capacity = {
			bytes: Math.min(...limits.map(limit => limit.bytes)),
			entries: Math.min(...limits.map(limit => limit.entries)),
		};
		this.evictOverflow();
	}

	private evictOverflow(): void {
		for (const [key, cached] of this.entries) {
			if (this.usedBytes <= this.capacity.bytes && this.entries.size <= this.capacity.entries) break;
			this.delete(key, cached);
		}
	}

	private delete(key: string, cached: TextContent): void {
		if (this.entries.get(key) !== cached) return;
		this.entries.delete(key);
		this.usedBytes -= cached.sizeBytes;
	}
}

function cacheKey(file: ScopedFile, filesystem: WorkspaceFileSystem): string {
	return [
		filesystem.identity,
		file.path,
		file.snapshot.identity,
		file.snapshot.version,
		file.snapshot.sizeBytes,
	].join("\0");
}
