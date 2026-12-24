import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import { ConfirmAction } from "../../../../../src/gui/frontend/ui/feedback/confirm-action.tsx";
import { TooltipProvider } from "../../../../../src/gui/frontend/ui/floating/tooltip.tsx";
import { useReactFixture } from "../../../helpers/react-fixture.ts";

const render = useReactFixture();

it("删除确认的图标变形不延迟第二次点击", async () => {
	const confirm = vi.fn();
	await render(createElement(TooltipProvider, null, createElement(ConfirmAction, { label: "删除会话", disabled: false, confirm })));
	const button = document.querySelector("button");
	if (!button) throw new Error("缺少删除按钮");
	await act(async () => button.click());
	expect(confirm).not.toHaveBeenCalled();
	expect(button.getAttribute("aria-label")).toBe("确认删除会话");
	await act(async () => button.click());
	expect(confirm).toHaveBeenCalledOnce();
	expect(button.getAttribute("aria-label")).toBe("删除会话");
});
