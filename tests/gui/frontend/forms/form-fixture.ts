import { act } from "react";
import { assert, beforeEach, vi } from "vitest";
import { useReactFixture } from "../../helpers/react-fixture.ts";

export function useFormFixture() {
	const render = useReactFixture();
	beforeEach(() => {
		vi.stubGlobal("HTMLFormElement", window.HTMLFormElement);
		vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
	});
	return render;
}

export function button(label: string, root: ParentNode = document) {
	return root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}

export function requireButton(label: string) {
	const element = button(label);
	if (!element) throw new Error(`缺少按钮 ${label}`);
	return element;
}

export function named(text: string, root: ParentNode | null = document) {
	if (!root) throw new Error(`缺少按钮所在区域 ${text}`);
	return [...root.querySelectorAll("button")].find((entry) => entry.textContent === text);
}

export async function click(target: string | HTMLElement | null | undefined) {
	const element = typeof target === "string" ? named(target) : target;
	assert.isOk(element, typeof target === "string" ? `缺少按钮 ${target}` : "缺少点击目标");
	await act(async () => element.click());
}
