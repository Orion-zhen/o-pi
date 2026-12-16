import { homedir } from "node:os";
import path from "node:path";
import { chromium, defineConfig } from "@playwright/test";
import which from "which";

function systemBrowsers() {
	if (process.platform === "darwin") {
		const roots = ["/Applications", path.join(homedir(), "Applications")];
		return ["Google Chrome", "Microsoft Edge", "Chromium", "Brave Browser", "Vivaldi"].flatMap(name =>
			roots.map(root => path.join(root, `${name}.app`, "Contents/MacOS", name)));
	}
	if (process.platform === "win32") {
		const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA];
		return [
			"Google/Chrome/Application/chrome.exe",
			"Microsoft/Edge/Application/msedge.exe",
			"Chromium/Application/chrome.exe",
			"BraveSoftware/Brave-Browser/Application/brave.exe",
			"Vivaldi/Application/vivaldi.exe",
		].flatMap(file => roots.flatMap(root => root ? [path.join(root, file)] : []));
	}
	return [
		"google-chrome", "google-chrome-stable", "microsoft-edge", "microsoft-edge-stable",
		"chromium", "chromium-browser", "brave-browser", "brave-browser-stable", "brave", "vivaldi", "vivaldi-stable",
	];
}

function browserOptions() {
	for (const candidate of systemBrowsers()) {
		const executablePath = which.sync(candidate, { nothrow: true });
		if (executablePath) return { launchOptions: { executablePath } };
	}
	return which.sync(chromium.executablePath(), { nothrow: true }) ? { channel: "chromium" } : {};
}

export default defineConfig({
	testDir: "tests/gui/frontend",
	testMatch: "**/*.e2e.ts",
	use: { headless: true, ...browserOptions() },
	timeout: 120_000,
	expect: { timeout: 15_000 },
	workers: 1,
	projects: [
		{ name: "desktop", use: { viewport: { width: 1200, height: 820 } } },
		{ name: "phone", use: { viewport: { width: 390, height: 844 } } },
	],
});
