import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "../../../../../src/gui/frontend/ui/tooltip.tsx";
import { ModelManager } from "../../../../../src/gui/frontend/features/models/model-manager.tsx";
import type { Send } from "../../../../../src/gui/frontend/connection/connection.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";
import { modelFixture, sessionSnapshot } from "../../../../helpers/snapshot-fixture.ts";

const render = useReactFixture();
beforeEach(() => {
	vi.stubGlobal("HTMLFormElement", window.HTMLFormElement);
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
});
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

async function renderForSave(persist: () => Promise<void>) {
	const send: Send = async action => {
		if (action.action === "persistModels") return persist();
		expect(action).toEqual({ action: "refreshModelCatalog" });
	};
	await render(<TooltipProvider><ModelManager snapshot={{ ...sessionSnapshot(), modelScopeChanged: true }} send={send} disabled={false} /></TooltipProvider>);
	const save = document.querySelector<HTMLButtonElement>(".model-manager-footer button");
	if (!save) throw new Error("缺少保存按钮");
	return save;
}

it("保存失败在模型区域保留原文，重试成功清除错误并恢复按钮", async () => {
	const failure = "EACCES: permission denied\n/workspace/models.json";
	const persist = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error(failure)).mockResolvedValue(undefined);
	const save = await renderForSave(persist);
	await act(async () => save.click());
	expect(document.querySelector('[role="alert"]')?.textContent).toBe(failure);
	expect(save.disabled).toBe(false);
	await act(async () => save.click());
	expect(persist).toHaveBeenCalledTimes(2);
	expect([...document.querySelectorAll('[role="alert"]')].filter((element) => !element.closest('[aria-hidden="true"]'))).toEqual([]);
	expect(save.disabled).toBe(false);
});

it("模型保存期间禁止重复提交，关闭面板不中断写入", async () => {
	const result = Promise.withResolvers<void>();
	const persist = vi.fn(() => result.promise);
	const save = await renderForSave(persist);
	await act(async () => save.click());
	expect(save.disabled).toBe(true);
	await render(null);
	await act(async () => result.resolve());
	expect(persist).toHaveBeenCalledTimes(1);
});

it("可切换到另一提供方的同名模型", async () => {
	const send = vi.fn<Send>().mockResolvedValue(undefined);
	const snapshot = { ...sessionSnapshot(), model: modelFixture({ provider: "zebra" }),
		models: ["zebra", "alpha"].map(provider => modelFixture({ provider })) };
	await render(<TooltipProvider><ModelManager snapshot={snapshot} send={send} disabled={false} /></TooltipProvider>);
	expect(button("当前模型 zebra/test")?.disabled).toBe(true);
	await act(async () => button("使用模型 alpha/test")?.click());
	expect(send).toHaveBeenCalledWith({ action: "model", provider: "alpha", id: "test" });
});

it("已选模型按实际索引移动，目录外模型仍可排序，未选模型没有移动操作", async () => {
	const send = vi.fn<Send>().mockResolvedValue(undefined);
	const snapshot = { ...sessionSnapshot(), scopedModels: ["local/first", "local/missing", "local/last"],
		models: ["first", "last", "other"].map((id) => modelFixture({ provider: "local", id, name: id, contextWindow: 1000 })) };
	const view = () => <TooltipProvider><ModelManager snapshot={snapshot} send={send} disabled={false} /></TooltipProvider>;
	await render(view());
	expect(button("上移 local/first")?.disabled).toBe(true);
	expect(button("下移 local/last")?.disabled).toBe(true);
	expect(button("上移 local/other")).toBeNull();
	expect(button("下移 local/other")).toBeNull();
	const up = button("上移 local/missing");
	if (!up) throw new Error("缺少上移按钮");
	await act(async () => up.click());
	expect(send).toHaveBeenLastCalledWith({ action: "scopeModels", models: ["local/missing", "local/first", "local/last"] });

	snapshot.scopedModels = ["local/missing", "local/first", "local/last"];
	await render(view());
	expect(button("上移 local/missing")?.disabled).toBe(true);
	const down = button("下移 local/missing");
	if (!down) throw new Error("缺少下移按钮");
	await act(async () => down.click());
	expect(send).toHaveBeenLastCalledWith({ action: "scopeModels", models: ["local/first", "local/missing", "local/last"] });
});
