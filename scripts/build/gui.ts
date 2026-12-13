import { cp, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import config from "../../vite.gui.config.ts";
import { waitForBuilds } from "./parallel.ts";
import { buildReader } from "./reader.ts";

export async function buildGui(dir: string, output: string) {
	const outDir = path.join(dir, "gui");
	const pdf = path.join(outDir, "pdf");
	const source = fileURLToPath(new URL("../../node_modules/pdfjs-dist/", import.meta.url));
	await rm(outDir, { recursive: true, force: true });
	await mkdir(pdf, { recursive: true });
	const frontend = build({ ...config, configFile: false, build: { ...config.build, outDir, emptyOutDir: false } });
	await waitForBuilds([
		frontend,
		buildReader(config.root, config.resolve.alias, path.join(dir, "reader")),
		...["cmaps", "standard_fonts", "wasm"].map((name) => cp(path.join(source, name), path.join(pdf, name), { recursive: true })),
		cp(path.join(source, "build/pdf.worker.min.mjs"), path.join(pdf, "pdf.worker.mjs")),
	]);
	const result = await frontend;
	if (!("output" in result)) throw new Error("预期单次 GUI 构建输出");
	const maps = path.join(output, "gui-maps");
	await rm(maps, { recursive: true, force: true });
	await mkdir(maps, { recursive: true });
	const mappings = result.output.filter(item => item.fileName.endsWith(".map"));
	await waitForBuilds(mappings.map(({ fileName }) => rename(path.join(outDir, fileName), path.join(maps, path.basename(fileName)))));
	return result;
}
