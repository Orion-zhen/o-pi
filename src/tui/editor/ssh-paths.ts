import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import { completeWorkspacePaths, type CompletionWorkspace } from "../../harness/filesystem/services/path-completion.ts";

/** SDK 继续补全斜杠命令。文件候选只来自用户正在输入的远端目录。 */
export function sshPathCompletion(base: AutocompleteProvider, workspace: CompletionWorkspace): AutocompleteProvider {
	return {
		getSuggestions: async (lines, row, col, options) => {
			const line = (lines[row] ?? "").slice(0, col);
			const prefix = /(?:^|[\s=([{])(@?"[^"]*|[^\s="([{]*)$/u.exec(line)?.[1] ?? "";
			const at = prefix.startsWith("@"), raw = prefix.replace(/^@?"?/u, "");
			if (!at && !options.force && line.trimStart().startsWith("/")) return line.includes("@") ? null : base.getSuggestions(lines, row, col, options);
			if (!at && !options.force && !raw.includes("/") && !raw.startsWith(".") && (raw || !line)) return null;
			// 目录消失、权限不足或取消补全时均没有候选，不转交宿主文件补全器。
			const entries = await completeWorkspacePaths(workspace, raw, path => !path.includes('"'), options.signal).catch(() => []);
			if (options.signal.aborted) return null;
			const items = entries.map(({ label, value }) => ({ label,
				value: (at ? "@" : "") + (/\s/u.test(value) || prefix.includes('"') ? `"${value}"` : value),
			}));
			return items.length ? { prefix, items } : null;
		},
		applyCompletion: base.applyCompletion.bind(base),
		...(base.shouldTriggerFileCompletion && { shouldTriggerFileCompletion: base.shouldTriggerFileCompletion.bind(base) }),
	};
}
