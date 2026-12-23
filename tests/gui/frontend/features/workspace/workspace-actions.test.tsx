import { expect, it, vi } from "vitest";
import { WorkspaceChanges } from "../../../../../src/gui/frontend/features/workspace/workspace-tree.tsx";
import { TooltipProvider } from "../../../../../src/gui/frontend/ui/tooltip.tsx";
import { button, click } from "../../forms/form-fixture.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";

const render = useReactFixture();

it("变更行可直接从菜单引用路径，不打开预览，已删除文件没有行操作", async () => {
	vi.stubGlobal("CustomEvent", window.CustomEvent);
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
	const referenceFile = vi.fn(() => true);
	const openFile = vi.fn();
	const path = "src/页面.ts";
	await render(<TooltipProvider><WorkspaceChanges cwd="/project" selected={undefined} setError={vi.fn()}
		git={{ branch: "main", ignored: [], changes: [{ path, status: "M" }, { path: "old.ts", status: "D" }] }}
		referenceFile={referenceFile} openFile={openFile} /></TooltipProvider>);
	expect(button("文件操作 old.ts")).toBeNull();
	expect(button("old.ts")?.hasAttribute("aria-keyshortcuts")).toBe(false);
	await click(button(`文件操作 ${path}`));
	await click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === "引用路径"));
	await vi.waitFor(() => expect(referenceFile).toHaveBeenCalledExactlyOnceWith(path));
	expect(openFile).not.toHaveBeenCalled();
});
