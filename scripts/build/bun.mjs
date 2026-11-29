import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assetModule, collectAssets } from "./assets.mjs";
import { runtimePlugin } from "./plugins.mjs";

export async function buildBinary({ root, target, staging, ui, platform, output }) {
	await rm(output, { recursive: true, force: true });
	await mkdir(output, { recursive: true });
	const worker = target === "remote-worker";
	const resources = await collectAssets(root, staging, { platform, worker, extra: target === "web" ? [[ui, "gui"]] : [] });
	const generated = path.join(staging, "assets.ts");
	await writeFile(generated, assetModule(resources));
	const entry = path.join(staging, "entry.ts");
	const piRoot = new URL("../", import.meta.resolve("@earendil-works/pi-coding-agent"));
	const quickJs = worker ? "" : `import wasm from ${JSON.stringify(fileURLToPath(import.meta.resolve("quickjs-wasi/quickjs.wasm")))} with { type: "file" };
const { setEmbeddedQuickJSWasmPath } = await import(${JSON.stringify(fileURLToPath(new URL("dist/config.js", piRoot)))});
setEmbeddedQuickJSWasmPath(wasm);`;
	await writeFile(entry, `import ${JSON.stringify(path.join(root, "src/harness/runtime/binary.ts"))};
${quickJs}
await import(${JSON.stringify(path.join(root, "src", target, worker ? "main.ts" : "binary.ts"))});\n`);
	// Pi 的 Bun 发行入口约定这些 worker 路径，不改写上游实现。
	const workers = [];
	for (const relative of worker ? [] : ["utils/image-resize-worker", "extensions/codemode/worker"]) {
		const source = path.join(staging, `src/${relative}.ts`);
		await mkdir(path.dirname(source), { recursive: true });
		await writeFile(source, `import ${JSON.stringify(fileURLToPath(new URL(`dist/${relative}.js`, piRoot)))};\n`);
		workers.push(source);
	}
	const name = target === "tui" ? "opi" : `opi-${target}`;
	const result = await Bun.build({
		entrypoints: [entry, ...workers],
		root: staging,
		compile: {
			target: platform.bunTarget,
			outfile: path.join(output, platform.os === "win32" ? `${name}.exe` : name),
			autoloadDotenv: false,
			autoloadBunfig: false,
		},
		format: "esm",
		minify: true,
		bytecode: !worker,
		sourcemap: worker ? "none" : "linked",
		plugins: [runtimePlugin(), {
			name: "opi-asset-manifest",
			setup(build) {
				build.onResolve({ filter: /^opi:assets$/ }, () => ({ path: generated }));
			},
		}],
	});
	console.log(`Built ${result.outputs[0].path} (${resources.files.length} embedded assets)`);
}
