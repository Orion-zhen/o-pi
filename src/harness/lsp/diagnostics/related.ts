import type { LspWorkspace } from "../manager/workspace.ts";
import { fileUriToPath, workspaceRelativePath } from "../protocol/uri.ts";
import type { LspDiagnosticSnapshot, LspRelatedDiagnostics } from "../types.ts";
import { newDiagnosticItems } from "./ledger.ts";

/** 只消费本次拉取报告明确关联的文件，不推断全工作区因果关系。 */
export function relatedDiagnostics(
	workspace: LspWorkspace,
	reports: readonly LspDiagnosticSnapshot[],
	baselines: readonly LspDiagnosticSnapshot[],
	excluded: Set<string>,
): LspRelatedDiagnostics[] {
	const result: LspRelatedDiagnostics[] = [];
	for (const report of [...reports].sort((left, right) => left.uri < right.uri ? -1 : left.uri > right.uri ? 1 : 0)) {
		if (excluded.has(report.uri)) continue;
		const filePath = fileUriToPath(report.uri);
		const path = filePath === undefined ? undefined : workspaceRelativePath(workspace.root, filePath);
		if (path === undefined || workspace.route(path)?.server.id !== report.serverId) continue;
		const before = baselines.find(baseline => baseline.uri === report.uri);
		const items = (before ? newDiagnosticItems(report.items, before.items) : report.items)
			.filter((item) => item.severity === "error");
		if (items.length === 0) continue;
		result.push({ path, baseline: before ? "known" : "unknown", items: items.map(item => ({ ...item })) });
		excluded.add(report.uri);
	}
	return result;
}
