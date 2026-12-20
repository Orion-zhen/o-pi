import { expect, it, vi } from "vitest";
import { FilePreviewPanel } from "../../../../../src/gui/frontend/features/workspace/preview/file-preview.tsx";
import { rightClick, useChatFixture } from "../../../helpers/render.ts";

const render = useChatFixture();

it("预览标题在本地打开文件菜单，远程复制工作区路径，正文复制源码，选区优先", async () => {
	const fileMenu = vi.fn(async () => {});
	const copyMenu = vi.fn();
	vi.stubGlobal("opi", { fileMenu, copyMenu });
	const path = "src/main.ts";
	const text = "const value = 1;\n";
	const preview = (cwd: string) => render(<FilePreviewPanel cwd={cwd} setError={vi.fn()} close={vi.fn()} referenceFile={() => true}
		preview={{ path, result: { state: "ready", value: { path, content: { kind: "text", text }, diffs: [] } } }} />);
	await preview("/project");
	rightClick(".file-preview-path");
	expect(rightClick(".file-preview-path", "main")).toBe(false);
	await preview("ssh://host/project");
	rightClick(".file-preview-path");
	rightClick(".source-code code");
	expect(fileMenu).toHaveBeenCalledExactlyOnceWith("/project", path);
	expect(copyMenu.mock.calls).toEqual([[path], [text]]);
});
