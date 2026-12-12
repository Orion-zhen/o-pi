import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectAssets } from "./assets.mjs";
import { runtimePlugin } from "./plugins.mjs";

/** 生成依赖系统运行时的目录。桌面安装包也以此目录为输入。 */
export async function buildApp({ root, staging, target, platform, ui, appDir }) {
	const desktop = target === "desktop";
	const worker = target === "remote-worker";
	await mkdir(appDir, { recursive: true });
	await collectAssets(root, path.join(appDir, "resources"), { target: "node", platform, worker, ui,
		extra: target === "web" ? [[ui, "gui"]] : [],
	});
	const source = path.join(root, "src", target, desktop ? "backend/entry.ts" : "main.ts");
	const entry = path.join(staging, "entry.ts");
	await writeFile(entry, `import { fileURLToPath } from "node:url";
process.env.PI_OPI_RESOURCE_DIR = fileURLToPath(new URL("./resources", import.meta.url));
await import(${JSON.stringify(source)});\n`);
	const entries = [[entry, desktop ? "backend.mjs" : "main.mjs"]];
	if (!worker) entries.push([fileURLToPath(import.meta.resolve("@earendil-works/pi-codemode/worker")), "codemode-worker.js"],
		[path.join(root, "src/harness/platform/media/image/image-resize-worker.ts"), "image-resize-worker.js"]);
	if (desktop) entries.push([path.join(root, "src/desktop/main.ts"), "main.mjs"],
		[path.join(root, "src/desktop/bridge/preload.ts"), "preload.cjs"]);
	for (const [source, filename] of entries) {
		const result = await Bun.build({ entrypoints: [source], target: "node", format: filename.endsWith(".cjs") ? "cjs" : "esm",
			external: desktop ? ["electron"] : [], minify: true, plugins: [runtimePlugin()],
		});
		if (result.outputs.length !== 1) throw new Error(`Unexpected outputs: ${filename}`);
		await writeFile(path.join(appDir, filename), await result.outputs[0].arrayBuffer());
	}
	let manifest = { type: "module" };
	if (desktop) {
		await cp(ui, path.join(appDir, "ui"), { recursive: true });
		await cp(path.join(root, "assets/icons"), path.join(appDir, "icons"), { recursive: true });
		// electron-builder 要求三段版本号，桌面包使用 UTC 构建日期。
		const version = new Date().toISOString().slice(0, 10).split("-").map(Number).join(".");
		const electron = JSON.parse(await readFile(path.join(root, "node_modules/electron/package.json"), "utf8")).version;
		manifest = { ...manifest, name: "opi-desktop", productName: "opi-desktop", desktopName: "opi-desktop.desktop",
			version, main: "main.mjs", description: "opi-desktop", author: "Orion", license: "AGPL-3.0-only", engines: { electron } };
	}
	await writeFile(path.join(appDir, "package.json"), JSON.stringify(manifest, null, 2));
}
