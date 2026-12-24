import { cp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { build } from "vite";
import { hashedAsset } from "../../src/gui/backend/web-assets.ts";
import config from "../../vite.gui.config.ts";
import { waitForBuilds } from "./parallel.ts";
import { buildReader } from "./reader.ts";

const compress = promisify(gzip);

export async function buildGui(dir: string, output: string, target: "full" | "android" = "full") {
	const outDir = path.join(dir, "gui");
	const pdf = path.join(outDir, "pdf");
	const source = fileURLToPath(new URL("../../node_modules/pdfjs-dist/", import.meta.url));
	await rm(outDir, { recursive: true, force: true });
	await mkdir(outDir, { recursive: true });
	const frontend = build({ ...config, configFile: false, build: { ...config.build, outDir, emptyOutDir: false } });
	await waitForBuilds([
		frontend,
		...(target === "full" ? [buildReader(config.root, config.resolve.alias, path.join(dir, "reader"))] : []),
		...["cmaps", "standard_fonts", "wasm"].map((name) => cp(path.join(source, name), path.join(pdf, name), { recursive: true })),
		cp(path.join(source, "build/pdf.worker.min.mjs"), path.join(pdf, "pdf.worker.mjs")),
	]);
	const result = await frontend;
	if (!("output" in result)) throw new Error("预期单次 GUI 构建输出");
	const maps = path.join(output, "gui-maps");
	await rm(maps, { recursive: true, force: true });
	await mkdir(maps, { recursive: true });
	await waitForBuilds(result.output.map(async item => {
		const file = path.join(outDir, item.fileName);
		if (file.endsWith(".map")) await rename(file, path.join(maps, path.basename(file)));
		else if (target === "full" && hashedAsset.test(item.fileName)) {
			await writeFile(file + ".gz", await compress(item.type === "chunk" ? item.code : item.source));
		}
	}));
}
