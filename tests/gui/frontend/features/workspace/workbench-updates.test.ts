import { createElement } from "react";
import { expect, it, vi } from "vitest";
import type { Query, WorkspaceQuery } from "../../../../../src/protocol/queries.ts";
import type { WorkspaceEntry } from "../../../../../src/protocol/workspace.ts";
import { useWorkbench } from "../../../../../src/gui/frontend/features/workspace/use-workbench.ts";
import { WorkspaceTree } from "../../../../../src/gui/frontend/features/workspace/workspace-tree.tsx";
import { TooltipProvider } from "../../../../../src/gui/frontend/ui/floating/tooltip.tsx";
import { button, click } from "../../forms/form-fixture.ts";
import { useFileListFixture } from "./file-list-fixture.ts";

const render = useFileListFixture();

it("任务结束时不读取折叠目录，重新展开能看到深层新增文件", async () => {
	const directory = (path: string): WorkspaceEntry => ({ path, name: path.split("/").at(-1) ?? path, kind: "directory" });
	const directories: Record<string, WorkspaceEntry[]> = {
		"": [directory("src")], src: [directory("src/deep")], "src/deep": [directory("src/deep/leaf")], "src/deep/leaf": [],
	};
	const reads = new Set<string>();
	const query = vi.fn<Query<WorkspaceQuery>>().mockImplementation(async (request) => {
		if (request.query === "workspaceFiles") {
			reads.add(request.path);
			return directories[request.path] ?? [];
		}
		if (request.query === "workspaceGit") return null;
		throw new Error(`未请求预览: ${request.query}`);
	});
	function View({ running }: { running: boolean }) {
		const workbench = useWorkbench("/workspace", true, running, query as Query<WorkspaceQuery>);
		return createElement(TooltipProvider, null, createElement(WorkspaceTree, {
			cwd: "/workspace", workbench, openFile: vi.fn(), referenceFile: vi.fn(), setError: vi.fn(),
		}));
	}
	await render(createElement(View, { running: true }));
	for (const path of ["src", "src/deep", "src/deep/leaf", "src"]) await click(button(path));
	const path = "src/deep/leaf/new.ts";
	directories["src/deep/leaf"] = [{ path, name: "new.ts", kind: "file" }];
	reads.clear();
	await render(createElement(View, { running: false }));
	expect(reads).toEqual(new Set([""]));
	await click(button("src"));
	expect(button(path)).not.toBeNull();
});
