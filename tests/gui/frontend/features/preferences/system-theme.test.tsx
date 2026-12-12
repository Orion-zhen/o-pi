import { act, useLayoutEffect, useState } from "react";
import { expect, it, vi } from "vitest";
import { readGuiDefaults } from "../../../../../src/harness/runtime/host/config/preferences.ts";
import { previewDesktopSystemTheme, setThemePreview, usePreferences } from "@/features/preferences/use-preferences.ts";
import { animateThemeChange } from "@/ui/theme/transition.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";

vi.mock("@/ui/theme/transition.ts", () => ({ animateThemeChange: vi.fn() }));
const render = useReactFixture(() => setThemePreview(undefined));
const reportError = vi.fn();
const defaults = readGuiDefaults();

function Settings({ current }: { current: "light" | "dark" }) {
	const [system, setSystem] = useState(false);
	useLayoutEffect(() => setThemePreview(system ? "system" : undefined), [system]);
	usePreferences({ ...defaults, theme: current }, reportError);
	return <button onClick={(event) => previewDesktopSystemTheme(event.currentTarget, () => setSystem(true))} />;
}

it.each([
	{ current: "dark", dark: false, delayed: true },
	{ current: "light", dark: true, delayed: false },
	{ current: "light", dark: false, delayed: false },
	{ current: "dark", dark: true, delayed: false },
] as const)("从 $current 回到跟随系统（深色=$dark，媒体查询延迟=$delayed）", async ({ current, dark, delayed }) => {
	const media = Object.assign(new EventTarget(), { matches: current === "dark" });
	vi.stubGlobal("matchMedia", () => media);
	vi.stubGlobal("opi", { setAppearance: async ({ theme }: { theme: string }) => {
		if (theme === "system" && !delayed) media.matches = dark;
		return { dark: theme === "system" ? dark : theme === "dark", transparencySupported: true };
	} });
	const root = document.documentElement;
	const reveal = vi.mocked(animateThemeChange).mockClear().mockImplementation((_origin, update) => {
		expect(root.dataset.theme).toBe(current);
		update();
	});
	await render(<Settings current={current} />);
	await act(async () => document.querySelector("button")?.click());
	if (delayed) {
		expect(reveal).not.toHaveBeenCalled();
		expect(root.dataset.theme).toBe(current);
		media.matches = dark;
		media.dispatchEvent(new Event("change"));
	}
	expect(reveal).toHaveBeenCalledTimes(dark === (current === "dark") ? 0 : 1);
	expect(root.dataset.theme).toBe("system");
});
