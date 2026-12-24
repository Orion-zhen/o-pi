import { expect, it, vi } from "vitest";
import { WorkspaceChanges } from "../../../../../src/gui/frontend/features/workspace/workspace-tree.tsx";
import { TooltipProvider } from "../../../../../src/gui/frontend/ui/floating/tooltip.tsx";
import { button, click } from "../../forms/form-fixture.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";

const render = useReactFixture();

it("变更行可直接从菜单引用路径，不打开预览，已删除文件没有行操作", async () => {
	vi.stubGlobal("CustomEvent", window.CustomEvent);
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
	const referenceFile = vi.fn(() => true);
	const openFile = vi.fn();
	const path = "src/页面.ts";
	await render(<TooltipProvider><WorkspaceChanges cwd="/project" canRead selected={undefined} setError={vi.fn()}
		git={{ branch: "main", ignored: [], changes: [{ path, status: "M" }, { path: "old.ts", status: "D" }] }}
		referenceFile={referenceFile} openFile={openFile} /></TooltipProvider>);
	expect(button("文件操作 old.ts")).toBeNull();
	await click(button(`文件操作 ${path}`));
	await click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === "引用路径"));
	await vi.waitFor(() => expect(referenceFile).toHaveBeenCalledExactlyOnceWith(path));
	expect(openFile).not.toHaveBeenCalled();
	await click(button("old.ts"));
	expect(openFile).toHaveBeenCalledWith("old.ts");
});

it("远端断连时保留变更列表，但禁用文件预览入口", async () => {
	await render(<TooltipProvider><WorkspaceChanges cwd="ssh://devbox/project" canRead={false} selected={undefined} setError={vi.fn()}
		git={{ branch: "main", ignored: [], changes: [{ path: "README.md", status: "M" }] }}
		referenceFile={vi.fn()} openFile={vi.fn()} /></TooltipProvider>);
	expect(button("README.md")?.disabled).toBe(true);
});
