import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectAssets } from "./assets.mjs";
import { runtimePlugin } from "./plugins.mjs";

export async function buildBinary({ root, target, staging, ui, platform, output }) {
	await rm(output, { recursive: true, force: true });
	await mkdir(output, { recursive: true });
	const worker = target === "remote-worker";
	const resources = await collectAssets(root, staging, { platform, worker, extra: target === "web" ? [[ui, "gui"]] : [] });
	const entry = path.join(staging, "entry.ts");
	const piRoot = new URL("../", import.meta.resolve("@earendil-works/pi-coding-agent"));
	const imports = resources.map(source => `import ${JSON.stringify(source)} with { type: "file" };`);
	const piSetup = worker ? "" : `process.env.PI_PACKAGE_DIR = import.meta.dir + "/pi";
const { setEmbeddedQuickJSWasmPath } = await import(${JSON.stringify(fileURLToPath(new URL("dist/config.js", piRoot)))});
setEmbeddedQuickJSWasmPath(import.meta.dir + "/wasm/quickjs.wasm");`;
	await writeFile(entry, `${imports.join("\n")}
process.env.PI_OPI_RESOURCE_DIR = import.meta.dir;
${piSetup}
await import(${JSON.stringify(path.join(root, "src", target, "main.ts"))});\n`);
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
		naming: { asset: "[dir]/[name].[ext]" },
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
		plugins: [runtimePlugin()],
	});
	console.log(`Built ${result.outputs[0].path} (${resources.length} embedded assets)`);
}
