import { copyFile, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TREE_SITTER_LANGUAGES } from "../../src/harness/syntax-tree/grammars.ts";
import { runtimePlugin } from "./plugins.mjs";
import { hostPlatform } from "./platform.mjs";
import { prepareNativeModules } from "./native.mjs";

const require = createRequire(import.meta.url);
const piRoot = fileURLToPath(new URL("../", import.meta.resolve("@earendil-works/pi-coding-agent")));
export async function collectAssets(root, staging, { target = "bun", platform = hostPlatform(), worker = false, tui = false, extra = [] } = {}) {
	const files = [];
	async function add(source, destination) {
		const metadata = await stat(source);
		if (metadata.isDirectory()) {
			for (const name of (await readdir(source)).sort()) await add(path.join(source, name), `${destination}/${name}`);
			return;
		}
		const target = path.join(staging, destination);
		await mkdir(path.dirname(target), { recursive: true });
		await copyFile(source, target);
		files.push(target);
	}
	for (const directory of ["defaults", "schemas"]) await add(path.join(root, "agent", directory), `agent/${directory}`);
	if (!worker) {
		if (platform.os !== "win32") await add(path.join(root, "assets/sudo-askpass.sh"), "assets/sudo-askpass.sh");
		for (const name of ["package.json", "README.md", "LICENSE"]) await add(path.join(root, name), name);
		await add(path.join(root, "docs"), "docs");
		for (const name of ["package.json", "README.md", "CHANGELOG.md", "docs", "examples"]) await add(path.join(piRoot, name), `pi/${name}`);
		await add(path.join(piRoot, "dist/modes/interactive/theme"), target === "node" ? "pi/dist/modes/interactive/theme" : "pi/theme");
		await add(path.join(piRoot, "dist/modes/interactive/assets"), target === "node" ? "pi/dist/modes/interactive/assets" : "pi/assets");
		if (!tui) await add(path.join(root, "assets/export-html"), "assets/export-html");
		else await add(path.join(piRoot, "dist/core/export-html"), target === "node" ? "pi/dist/core/export-html" : "pi/export-html");
	}
	const wasmSpecs = new Set(["web-tree-sitter/web-tree-sitter.wasm", ...Object.values(TREE_SITTER_LANGUAGES).map(({ grammar }) => grammar)]);
	for (const spec of wasmSpecs) await add(require.resolve(spec), `wasm/${spec}`);
	await add(require.resolve("@silvia-odwyer/photon-node/photon_rs_bg.wasm"), "wasm/photon_rs_bg.wasm");
	if (!worker) await add(require.resolve("quickjs-wasi/quickjs.wasm"), "wasm/quickjs.wasm");
	for (const directory of ["cmaps", "standard_fonts", "wasm"]) await add(path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), directory), `pdf/${directory}`);
	await add(require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"), "pdf/pdf.worker.mjs");

	const nativePackages = path.join(staging, "native-packages");
	try {
		for (const [name, source] of await prepareNativeModules(platform, nativePackages, worker)) {
			await add(source, `native/${name}.node`);
		}
	} finally {
		await rm(nativePackages, { recursive: true, force: true });
	}

	for (const [name, entry] of [
		["parser-worker", path.join(root, "src/harness/file-tools/grep/parser-worker.ts")],
		["regex-worker", path.join(root, "src/harness/file-tools/grep/regex-worker.ts")],
		["heic-worker", path.join(root, "src/harness/media/heic-worker.ts")],
	]) {
		const output = path.join(staging, "workers", `${name}.mjs`);
		const result = await Bun.build({ entrypoints: [entry], target, format: "esm", minify: true, plugins: [runtimePlugin()] });
		if (result.outputs.length !== 1) throw new Error(`Unexpected worker outputs: ${name}`);
		await mkdir(path.dirname(output), { recursive: true });
		await writeFile(output, await result.outputs[0].arrayBuffer());
		files.push(output);
	}
	for (const [source, destination] of extra) await add(source, destination);
	return files;
}
