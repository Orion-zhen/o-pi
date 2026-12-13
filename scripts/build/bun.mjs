import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { appWorkers } from "./bundle.mjs";
import { runtimePlugin } from "./plugins.mjs";

export async function buildBinary({ root, target, name, staging, resources, platform, output }) {
	await mkdir(output, { recursive: true });
	const worker = target === "remote-worker";
	const entry = path.join(staging, "entry.ts");
	const imports = resources.map(source => `import ${JSON.stringify(source)} with { type: "file" };`);
	await writeFile(entry, `${imports.join("\n")}
process.env.PI_OPI_RESOURCE_DIR = import.meta.dir + "/resources";
await import(${JSON.stringify(path.join(root, "src", target, "main.ts"))});\n`);
	const workers = [];
	if (!worker) {
		for (const [name, entry] of appWorkers()) {
			const source = path.join(staging, name + ".ts");
			await writeFile(source, `import ${JSON.stringify(entry)};\n`);
			workers.push(source);
		}
	}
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
