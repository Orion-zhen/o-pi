import { expect, it, onTestFinished, vi } from "vitest";
import { button, click } from "../../forms/form-fixture.ts";
import { expectSaveEnabled, expectSourceBlocked, input, renderSettings, source } from "../../forms/settings-fixture.tsx";
import { SubagentProfilesSettings } from "../../../../../src/gui/frontend/features/subagent/profile-settings.tsx";
import * as popover from "../../../../../src/gui/frontend/ui/floating/popover.tsx";
import type { ConfigCommand } from "../../../../../src/gui/frontend/connection/connection.ts";
import type { ClientQueryResults } from "../../../../../src/protocol/queries.ts";

const original = "---\nname: scout\nmodel: &base dev/small\ndescription: *base\ntools: read\n---\n";

async function renderProfile(content: string) {
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	const query = vi.fn().mockResolvedValue({
		files: [{ source: "pi", file: "scout.md", content, link: false }], warnings: [],
	} satisfies ClientQueryResults["subagentProfiles"]);
	await renderSettings(<SubagentProfilesSettings query={query} send={send} disabled={false} models={[]} tools={[]} />);
	return send;
}

it("重置模型会删除仍被引用的 YAML 锚点时提示错误，保留上次有效表单和草稿", async () => {
	const inline = vi.spyOn(popover, "PopoverContent").mockImplementation(({ children }) => <>{children}</>);
	onTestFinished(() => inline.mockRestore());
	await renderProfile(original);
	await click(button("展开 scout"));
	const context = () => document.querySelector<HTMLButtonElement>('[role="switch"]');
	const alert = () => document.querySelector('[role="alert"]:not([aria-hidden="true"])');
	await click(context());
	await click(button("模型"));
	await click("使用默认模型");
	expect(button("模型")?.textContent).toBe("dev/small");
	expect(context()?.getAttribute("aria-checked")).toBe("false");
	expect(alert()?.textContent).toMatch(/修改未生效.*base/);
	expectSaveEnabled(true);
	await click(context());
	expect(alert()).toBeNull();
	expectSaveEnabled(false);
	await click("scout.md");
	expect(source("预设 Markdown").defaultValue).toBe(original);
});

it("无效 YAML 保留原文，修复后可回到表单并保存", async () => {
	const broken = original.replace("&base ", "");
	const send = await renderProfile(broken);
	await click(button("展开 scout.md"));
	const editor = source("预设 Markdown");
	expect(editor.defaultValue).toBe(broken);
	expectSourceBlocked();
	await input(original, editor);
	await click("表单");
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveSubagentProfile", source: "pi", file: "scout.md", original: broken, content: original });
});
