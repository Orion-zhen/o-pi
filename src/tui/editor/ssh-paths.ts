import { posix } from "node:path";
import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import { resolveNativeInputPath } from "../../harness/filesystem/kernel/access-policy.ts";
import type { NativeFileSystem } from "../../harness/filesystem/contracts/native.ts";

/** SDK 继续补全斜杠命令。文件候选只来自用户正在输入的远端目录。 */
export function sshPathCompletion(base: AutocompleteProvider, workspace: { root: string; homeDirectory: string; native: Pick<NativeFileSystem, "readdir"> }): AutocompleteProvider {
	return {
		getSuggestions: async (lines, row, col, options) => {
			const line = (lines[row] ?? "").slice(0, col);
			const prefix = /(?:^|[\s=([{])(@?"[^"]*|[^\s="([{]*)$/u.exec(line)?.[1] ?? "";
			const at = prefix.startsWith("@"), raw = prefix.replace(/^@?"?/u, "");
			if (!at && !options.force && line.trimStart().startsWith("/")) return line.includes("@") ? null : base.getSuggestions(lines, row, col, options);
			if (!at && !options.force && !raw.includes("/") && !raw.startsWith(".") && (raw || !line)) return null;
			const slash = raw.lastIndexOf("/") + 1, dir = raw.slice(0, slash), query = raw.slice(slash).toLowerCase();
			const target = resolveNativeInputPath(workspace.root, dir || ".", workspace.homeDirectory, posix);
			// 目录消失、权限不足或取消补全时均没有候选，不转交宿主文件补全器。
			const entries = await workspace.native.readdir(target, { signal: options.signal }).catch(() => []);
			if (options.signal.aborted) return null;
			const items = entries.filter(e => !/["\p{Cc}]/u.test(e.name) && e.name !== ".git" && e.name.toLowerCase().includes(query))
				.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 40).map(e => {
					const label = e.name + (e.kind === "directory" ? "/" : ""), name = dir + label;
					return { label, value: (at ? "@" : "") + (/\s/u.test(name) || prefix.includes('"') ? `"${name}"` : name) };
				});
			return items.length ? { prefix, items } : null;
		},
		applyCompletion: base.applyCompletion.bind(base),
		...(base.shouldTriggerFileCompletion && { shouldTriggerFileCompletion: base.shouldTriggerFileCompletion.bind(base) }),
	};
}
