import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectAssets } from "./assets.mjs";
import { runtimePlugin } from "./plugins.mjs";

export async function buildDesktop({ root, ui, platform, output, directoryOnly }) {
	const appDir = path.join(output, "app");
	await rm(output, { recursive: true, force: true });
	await mkdir(appDir, { recursive: true });
	await collectAssets(root, path.join(appDir, "resources"), { target: "node", platform });
	const piRoot = new URL("../", import.meta.resolve("@earendil-works/pi-coding-agent"));
	const backendEntry = path.join(output, "backend-entry.ts");
	await writeFile(backendEntry, `import { fileURLToPath } from "node:url";
import ${JSON.stringify(path.join(root, "src/desktop/backend/environment.ts"))};
const { setEmbeddedQuickJSWasmPath } = await import(${JSON.stringify(fileURLToPath(new URL("dist/config.js", piRoot)))});
setEmbeddedQuickJSWasmPath(fileURLToPath(new URL("./resources/wasm/quickjs.wasm", import.meta.url)));
await import(${JSON.stringify(path.join(root, "src/desktop/backend/entry.ts"))});\n`);
	for (const [source, filename, format] of [
		[path.join(root, "src/desktop/main.ts"), "main.mjs", "esm"],
		[path.join(root, "src/desktop/bridge/preload.ts"), "preload.cjs", "cjs"],
		[backendEntry, "backend.mjs", "esm"],
		[fileURLToPath(new URL("dist/extensions/codemode/worker.js", piRoot)), "codemode-worker.js", "esm"],
		[fileURLToPath(new URL("dist/utils/image-resize-worker.js", piRoot)), "image-resize-worker.js", "esm"],
	]) {
		const result = await Bun.build({
			entrypoints: [source],
			target: "node",
			format,
			define: { PI_BUNDLED_NODE: "true" },
			external: ["electron"],
			minify: true,
			plugins: [runtimePlugin()],
		});
		if (result.outputs.length !== 1) throw new Error(`Unexpected desktop outputs: ${filename}`);
		await writeFile(path.join(appDir, filename), await result.outputs[0].arrayBuffer());
	}
	await rm(backendEntry);
	await cp(ui, path.join(appDir, "ui"), { recursive: true });
	await cp(path.join(root, "assets/icons"), path.join(appDir, "icons"), { recursive: true });
	const { version } = JSON.parse(await readFile(new URL("package.json", piRoot), "utf8"));
	await writeFile(
		path.join(appDir, "package.json"),
		JSON.stringify(
			{
				name: "opi-desktop",
				productName: "opi-desktop",
				desktopName: "opi-desktop.desktop",
				version,
				type: "module",
				main: "main.mjs",
				description: "opi-desktop SDK host",
				author: "Orion",
				license: "AGPL-3.0-only",
			},
			null,
			2,
		),
	);
	console.log(`Built desktop app: ${appDir}`);
	if (directoryOnly) return;
	if (platform.os === "win32" && process.platform !== "win32") process.env.USE_SYSTEM_WINE = "true";
	const { build, createTargets, Platform } = await import("electron-builder");
	const electronVersion = JSON.parse(
		await readFile(path.join(root, "node_modules/electron/package.json"), "utf8"),
	).version;
	await build({
		projectDir: appDir,
		targets: createTargets([Platform.fromString(platform.os)], undefined, platform.arch),
		config: {
			appId: "dev.orion.opi",
			productName: "opi-desktop",
			executableName: "opi-desktop",
			artifactName: "opi-desktop.${ext}",
			electronVersion,
			asar: true,
			asarUnpack: ["backend.mjs", "image-resize-worker.js", "codemode-worker.js", "resources/**/*", "ui/**/*"],
			npmRebuild: false,
			protocols: [{ name: "opi-desktop", schemes: ["opi-desktop"] }],
			fileAssociations: [{ ext: "jsonl", name: "Pi session", role: "Viewer", rank: "Alternate" }],
			directories: { output: path.join(output, "release") },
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
