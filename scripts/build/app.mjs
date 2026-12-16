import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { bundle } from "./bundle.mjs";

/** 生成依赖系统运行时的目录。桌面安装包也以此目录为输入。 */
export async function buildApp({ root, staging, target, appDir }) {
	const desktop = target === "desktop";
	const source = path.join(root, "src", target, desktop ? "backend/entry.ts" : "main.ts");
	const entry = path.join(staging, "entry.ts");
	await writeFile(entry, `import { fileURLToPath } from "node:url";
process.env.PI_OPI_RESOURCE_DIR = fileURLToPath(new URL("./resources", import.meta.url));
await import(${JSON.stringify(source)});\n`);
	const entries = [[entry, desktop ? "backend.mjs" : "main.mjs"]];
	if (desktop) entries.push([path.join(root, "src/desktop/main.ts"), "main.mjs"],
		[path.join(root, "src/desktop/bridge/preload.ts"), "preload.cjs"]);
	for (const [source, filename] of entries) {
		const options = {};
		if (desktop) options.external = ["electron"];
		if (filename.endsWith(".cjs")) options.format = "cjs";
		const artifact = await bundle(source, "node", options);
		await Bun.write(path.join(appDir, filename), artifact);
	}
	let manifest = { type: "module" };
	if (desktop) {
		// electron-builder 要求三段版本号，桌面包使用 UTC 构建日期。
		const version = new Date().toISOString().slice(0, 10).split("-").map(Number).join(".");
		const electron = JSON.parse(await readFile(path.join(root, "node_modules/electron/package.json"), "utf8")).version;
		manifest = { ...manifest, name: "opi-desktop", productName: "opi-desktop", desktopName: "opi-desktop.desktop",
			version, main: "main.mjs", description: "opi-desktop", author: "Orion", license: "AGPL-3.0-only", engines: { electron } };
	}
	await writeFile(path.join(appDir, "package.json"), JSON.stringify(manifest, null, 2));
}
