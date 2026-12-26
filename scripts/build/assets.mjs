import { copyFile, mkdir, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pLimit from "p-limit";
import { TREE_SITTER_LANGUAGES } from "../../src/harness/platform/syntax-tree/grammars.ts";
import { appWorkers, bundle } from "./bundle.mjs";
import { resolveCanvas } from "./native.mjs";
import { waitForBuilds } from "./parallel.ts";

const require = createRequire(import.meta.url);
const limit = pLimit(16);

async function directory(root, destination) {
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	return entries.filter(entry => !entry.isDirectory()).map(entry => {
		const file = path.join(entry.parentPath, entry.name);
		return [file, path.join(destination, path.relative(root, file))];
	});
}

function under(prefix, files) {
	return files.map(([source, name]) => [source, path.join(prefix, name)]);
}

export async function sharedAssets(root, staging, platform) {
	const files = [[path.join(root, "LICENSE"), "licenses/opi.txt"]];
	for (const dir of ["configs/defaults", "configs/schemas"]) files.push(...await directory(path.join(root, dir), dir));
	const wasm = new Set(["web-tree-sitter/web-tree-sitter.wasm", ...Object.values(TREE_SITTER_LANGUAGES).map(({ grammar }) => grammar)]);
	for (const spec of wasm) files.push([require.resolve(spec), `wasm/${spec}`]);
	files.push([require.resolve("@silvia-odwyer/photon-node/photon_rs_bg.wasm"), "wasm/photon_rs_bg.wasm"]);
	// Android 的文本引擎不携带依赖原生 Canvas 的 PDF 资源。
	if (platform.os !== "android") {
		const pdf = path.dirname(require.resolve("pdfjs-dist/package.json"));
		for (const dir of ["cmaps", "standard_fonts", "wasm"]) files.push(...await directory(path.join(pdf, dir), `pdf/${dir}`));
		files.push([path.join(pdf, "legacy/build/pdf.worker.min.mjs"), "pdf/pdf.worker.mjs"]);
		files.push([await resolveCanvas(platform, path.join(staging, "native-packages")), "native/canvas.node"]);
	}
	return under("resources", files);
}

export async function localAssets(root, platform) {
	const files = await directory(path.join(root, "docs"), "docs");
	if (platform.os !== "win32" && platform.os !== "android") files.push([path.join(root, "assets/sudo-askpass.sh"), "assets/sudo-askpass.sh"]);
	for (const name of ["README.md", "configs/models.example.jsonc"]) files.push([path.join(root, name), name]);
	files.push([require.resolve("quickjs-wasi/quickjs.wasm"), "wasm/quickjs.wasm"]);
	files.push([fileURLToPath(import.meta.resolve("linkedom/worker")), "workers/linkedom.js"]);
	files.push([path.join(root, "src/harness/tools/web/render/page.js"), "workers/page.js"]);
	return under("resources", files);
}

export async function guiAssets(dir) {
	const frontend = await directory(path.join(dir, "gui"), "");
	const reader = await directory(path.join(dir, "reader"), "resources/assets/reader");
	return { frontend, reader };
}

export async function withWorkers(assets, runtime) {
	const { root, shared, local } = assets;
	const workers = [];
	for (const source of [
		"tools/files/grep/analysis/parser-worker.ts",
		"tools/files/grep/scan/regex-worker.ts",
		"platform/media/heic/heic-worker.ts",
	]) {
		const artifact = await bundle(path.join(root, "src/harness", source), runtime);
		workers.push([artifact, `resources/workers/${path.basename(source, ".ts")}.mjs`]);
	}
	const result = { ...assets, shared: [...shared, ...workers] };
	if (!local.length) return result;
	const renderer = await bundle(path.join(root, "src/harness/tools/web/render/render-worker.ts"), runtime);
	result.local = [...local, [renderer, "resources/workers/render-worker.mjs"]];
	if (runtime === "bun") return result;
	for (const [name, entry] of appWorkers()) result.local.push([await bundle(entry, "node"), `${name}.js`]);
	return result;
}

async function filesFor(target, { root, shared, local, gui }) {
	if (target === "remote-worker") return shared;
	const files = [...shared, ...local];
	if (target === "tui" || target === "android") return files;

	const { frontend, reader } = await gui;
	files.push(...reader);
	if (target === "web") return [...files, ...under("resources/gui", frontend)];
	return [...files, ...under("ui", frontend), ...await directory(path.join(root, "assets/icons"), "icons")];
}

export async function writeAssets(assets, target, dest) {
	const files = await filesFor(target, assets);
	const outputs = files.map(([source, name]) => [source, path.join(dest, name)]);
	const dirs = new Set(outputs.map(([, file]) => path.dirname(file)));
	await waitForBuilds([...dirs].map(dir => limit(() => mkdir(dir, { recursive: true }))));
	await waitForBuilds(outputs.map(([source, file]) => limit(() =>
		typeof source === "string" ? copyFile(source, file) : Bun.write(file, source),
	)));
	return outputs.map(([, file]) => file).sort();
}
