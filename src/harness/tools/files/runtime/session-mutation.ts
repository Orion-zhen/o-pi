import type { FileToolsInvocation } from "./host.ts";
import type { ObservationEntry } from "./observation-store.ts";

export interface SessionMutationScope {
	finish(): Promise<void>;
	dispose(): void;
}

/** 捕获一次模型命令的变更窗口，但不采纳命令开始前已经 stale 的文件。 */
export async function createSessionMutationScope(opened: FileToolsInvocation, observations: readonly ObservationEntry[]): Promise<SessionMutationScope> {
	const limits = opened.limits;
	const maxBytes = Math.max(limits.read_max_file_bytes, limits.write_max_file_bytes, limits.edit_max_file_bytes);
	const eligible: string[] = [];
	for (const { canonicalPath, version } of observations) {
		const current = await probeVersion(canonicalPath);
		if (current?.version.hash === version.hash) eligible.push(canonicalPath);
	}
	return {
		async finish() {
			try {
				for (const path of eligible) {
					const current = await probeVersion(path);
					if (current !== undefined) opened.observation.remember(current.file, current.version);
				}
			} finally {
				opened.dispose();
			}
		},
		dispose: opened.dispose,
	};

	async function probeVersion(canonicalPath: string) {
		const resolved = await opened.filesystem.paths.resolveExisting(canonicalPath, {
			expected: "file",
			followFinalSymlink: false,
		});
		if (!resolved.ok) return;
		const loaded = await opened.filesystem.content.readBytes(resolved.value, { maxBytes });
		if (!loaded.ok) return;
		return { file: resolved.value, version: { hash: loaded.value.hash, sizeBytes: loaded.value.sizeBytes } };
	}
}
