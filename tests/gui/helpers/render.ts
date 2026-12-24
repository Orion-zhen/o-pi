import { act, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { beforeEach, vi } from "vitest";
import { TooltipProvider } from "../../../src/gui/frontend/ui/floating/tooltip.tsx";
import { DisclosureMemoryContext, DisclosureMemory } from "../../../src/gui/frontend/ui/layout/disclosure-memory.ts";
import { PayloadQueryContext, type PayloadQuery } from "../../../src/gui/frontend/connection/query-context.ts";
import type { Query } from "../../../src/protocol/queries.ts";
import { useReactFixture } from "./react-fixture.ts";

export function renderWithTooltip(element: ReactNode) {
	return parseHTML(renderToStaticMarkup(createElement(TooltipProvider, null, element))).document;
}

export function useChatFixture(query: Query<PayloadQuery> = async () => { throw new Error("内联消息无需查询载荷"); }) {
	const render = useReactFixture(() => { Reflect.deleteProperty(window.HTMLElement.prototype, "getAnimations"); });
	let memory: DisclosureMemory;
	beforeEach(() => {
		memory = new DisclosureMemory();
		vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
		Object.defineProperty(window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
	});
	return (element: ReactNode) => render(createElement(PayloadQueryContext, { value: query },
		createElement(TooltipProvider, null, createElement(DisclosureMemoryContext, { value: memory }, element))));
}

export function rightClick(selector: string, selection = "") {
	const element = document.querySelector(selector);
	if (!element) throw new Error(`缺少元素 ${selector}`);
	vi.stubGlobal("getSelection", () => ({ toString: () => selection }));
	return !element.dispatchEvent(new window.Event("contextmenu", { bubbles: true, cancelable: true }));
}

export async function clickButton(selector: string) {
	const button = document.querySelector<HTMLButtonElement>(selector);
	if (!button) throw new Error(`缺少按钮 ${selector}`);
	await act(async () => button.click());
}
