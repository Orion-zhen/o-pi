import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { preserveEnv, useTempDir } from "../helpers/lifecycle.ts";

preserveEnv("NODE_ENV");
const temp = useTempDir("opi-gui-build-");

it("GUI 生产构建清理旧阅读器、单独保存映射、保留排错名称且不加载 IPC 校验器或未使用的字体", async () => {
	process.env.NODE_ENV = "production";
	const { buildGui } = await import("../../scripts/build/gui.ts");
	const staging = path.join(temp.path, "staging");
	const reader = path.join(staging, "reader");
	await mkdir(reader, { recursive: true });
	await writeFile(path.join(reader, "obsolete.gz"), "old");
	const result = await buildGui(staging, temp.path);
	expect((await readdir(reader)).sort()).toEqual(["math.gz", "mermaid.gz", "reader.gz"]);
	const ui = path.join(staging, "gui");
	const files = await readdir(ui, { recursive: true });
	expect(files.filter(file => file.endsWith(".map"))).toEqual([]);
	for (const name of files.filter(file => /\.(?:js|css)$/.test(file) && path.dirname(file) === "assets")) {
		const file = path.join(ui, name);
		expect(gunzipSync(await readFile(file + ".gz")).equals(await readFile(file)), name).toBe(true);
	}
	const maps = await readdir(path.join(temp.path, "gui-maps"));
	expect(maps.some(name => name.startsWith("index-") && name.endsWith(".js.map"))).toBe(true);
	expect(maps.some(name => name.includes("worker-") && name.endsWith(".js.map"))).toBe(true);
	for (const name of maps) expect(files).toContain(path.join("assets", name.slice(0, -4)));
	const worker = await readFile(path.join(ui, "pdf/pdf.worker.mjs"));
	expect(worker.equals(await readFile("node_modules/pdfjs-dist/build/pdf.worker.min.mjs"))).toBe(true);

	const chunks = result.output.filter((item) => item.type === "chunk");
	expect(chunks.length).toBeGreaterThan(0);
	const welcome = chunks.filter((chunk) => chunk.fileName.startsWith("assets/welcome-art-"));
	expect(welcome).toHaveLength(1);
	for (const name of ["character", "reveal"]) {
		expect(welcome.some((chunk) => Object.keys(chunk.modules).some((id) => id.endsWith(`/assets/welcome/${name}.svg?welcome`)))).toBe(true);
	}
	expect(chunks.some((chunk) => Object.keys(chunk.modules).some((id) => id.includes("/node_modules/linkedom/")))).toBe(false);
	expect(chunks.some((chunk) => chunk.code.includes("ReplyBreathing"))).toBe(true);
	expect(chunks.some((chunk) => chunk.map?.sources.some((source) => source?.endsWith("reply-breathing.tsx")))).toBe(true);
	expect(chunks.every((chunk) => !chunk.code.includes("//# sourceMappingURL="))).toBe(true);
	for (const chunk of chunks) {
		expect(Object.keys(chunk.modules).some((id) => id.includes("mathjax-newcm-font")), chunk.fileName).toBe(false);
		expect(Object.entries(chunk.modules).some(([id, module]) =>
			/\/src\/(?:gui\/shared\/protocol\/connection|harness\/runtime\/presentation\/protocol\/(?:actions|queries|schema))\.ts$/.test(id)
			&& module.renderedLength > 0), chunk.fileName).toBe(false);
	}
}, 30_000);
