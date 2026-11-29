import { readFile, rm } from "node:fs/promises";
import path from "node:path";

export async function packageDesktop({ appDir, platform, output }) {
	if (platform.os === "win32" && process.platform !== "win32") process.env.USE_SYSTEM_WINE = "true";
	const { build, createTargets, Platform } = await import("electron-builder");
	const { engines } = JSON.parse(await readFile(path.join(appDir, "package.json"), "utf8"));
	const release = path.join(output, "release");
	await rm(release, { recursive: true, force: true });
	await build({
		projectDir: appDir,
		targets: createTargets([Platform.fromString(platform.os)], undefined, platform.arch),
		config: {
			appId: "dev.orion.opi",
			productName: "opi-desktop",
			executableName: "opi-desktop",
			artifactName: "opi-desktop.${ext}",
			electronVersion: engines.electron,
			asar: true,
			asarUnpack: ["backend.mjs", "image-resize-worker.js", "codemode-worker.js", "resources/**/*", "ui/**/*"],
			npmRebuild: false,
			protocols: [{ name: "opi-desktop", schemes: ["opi-desktop"] }],
			fileAssociations: [{ ext: "jsonl", name: "Pi session", role: "Viewer", rank: "Alternate" }],
			directories: { output: release },
			files: ["**/*", "!**/*.map"],
			linux: { target: ["AppImage"], category: "Development", icon: "icons/linux", syncDesktopName: true },
			mac: {
				target: ["dmg"],
				category: "public.app-category.developer-tools",
				identity: "-",
				icon: "icons/icon.icns",
				extendInfo: {
					NSLocalNetworkUsageDescription: "opi-desktop 需要访问本地网络，以连接你配置的局域网模型 API 和其他本地服务。",
				},
			},
			win: { target: ["nsis"], icon: "icons/icon.ico" },
		},
	});
}
