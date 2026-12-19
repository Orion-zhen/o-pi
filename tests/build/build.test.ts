import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { preserveEnv, useTempDir } from "../helpers/lifecycle.ts";

preserveEnv("NODE_ENV");
const temp = useTempDir("opi-gui-build-");

it("GUI 发行包清理旧阅读器、压缩前端资源并单独保存排错映射", async () => {
	process.env.NODE_ENV = "production";
	const { buildGui } = await import("../../scripts/build/gui.ts");
	const staging = path.join(temp.path, "staging");
	const reader = path.join(staging, "reader");
	await mkdir(reader, { recursive: true });
	await writeFile(path.join(reader, "obsolete.gz"), "old");
	await buildGui(staging, temp.path);
	expect((await readdir(reader)).sort()).toEqual(["math.gz", "mermaid.gz", "reader.gz"]);
	const ui = path.join(staging, "gui");
	const files = await readdir(ui, { recursive: true });
	expect(files.filter(file => file.endsWith(".map"))).toEqual([]);
	for (const name of files.filter(file => /\.(?:js|css)$/.test(file) && path.dirname(file) === "assets")) {
		const file = path.join(ui, name);
		const content = await readFile(file);
		expect(gunzipSync(await readFile(file + ".gz")).equals(content), name).toBe(true);
		expect(content.includes("//# sourceMappingURL="), name).toBe(false);
	}
	const worker = await readFile(path.join(ui, "pdf/pdf.worker.mjs"));
	expect(worker.equals(await readFile("node_modules/pdfjs-dist/build/pdf.worker.min.mjs"))).toBe(true);

	const dir = path.join(temp.path, "gui-maps");
	const maps = await readdir(dir);
	expect(maps).toEqual(expect.arrayContaining([expect.stringMatching(/^index-.*\.js\.map$/), expect.stringMatching(/worker-.*\.js\.map$/)]));
	let mappedComponent = false;
	for (const name of maps) {
		const asset = path.join("assets", name.slice(0, -4));
		expect(files).toContain(asset);
		if (!name.endsWith(".js.map")) continue;
		const { sources }: { sources: string[] } = JSON.parse(await readFile(path.join(dir, name), "utf8"));
		expect(sources.filter(source => /mathjax-newcm-font|\/node_modules\/linkedom\/|\/gui\/shared\/protocol\/connection\.ts$/.test(source)), name).toEqual([]);
		if (sources.some(source => source.endsWith("/reply-breathing.tsx"))) {
			expect(await readFile(path.join(ui, asset), "utf8")).toContain("ReplyBreathing");
			mappedComponent = true;
		}
	}
	expect(mappedComponent).toBe(true);
}, 30_000);
