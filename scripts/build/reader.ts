import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { build, type AliasOptions, type Plugin } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { waitForBuilds } from "./parallel.ts";

const renderers = [
	{ id: "math", name: "opiMath", method: "renderFormula" },
	{ id: "mermaid", name: "opiMermaid", method: "renderMermaid" },
].map(renderer => ({ ...renderer, entry: `ui/content/${renderer.id}-renderer.ts` }));

// 阅读器保留调用入口，具体实现由导出的 HTML 按需嵌入。
const inlineRenderers: Plugin = {
	name: "reader-renderers",
	load(id) {
		const renderer = renderers.find(({ entry }) => id.endsWith(`/${entry}`));
		if (!renderer) return;
		const { method, name } = renderer;
		return `export const ${method} = (...args) => ${name}.${method}(...args)`;
	},
};

export async function buildReader(root: string, alias: AliasOptions, dir: string) {
	await rm(dir, { recursive: true, force: true });
	await mkdir(dir, { recursive: true });
	async function bundle({ id, name, entry }: { id: string; name: string; entry: string }) {
		const reader = id === "reader";
		const result = await build({
			configFile: false, root, define: { "process.env.NODE_ENV": JSON.stringify("production") }, resolve: { alias },
			plugins: reader ? [tailwindcss(), inlineRenderers] : [],
			build: {
				write: false, reportCompressedSize: false,
				lib: { entry, formats: ["iife"], name },
				rolldownOptions: { checks: { moduleLevelDirective: false }, output: { codeSplitting: false } },
			},
		});
		const output = Array.isArray(result) && result[0]?.output;
		if (!output) throw new Error(`缺少构建产物: ${entry}`);
		const [script, style] = output;
		if (output.length !== (reader ? 2 : 1) || (style && (style.type !== "asset" || !style.fileName.endsWith(".css")))) {
			throw new Error(`离线脚本产物不完整或包含外部资源: ${entry}`);
		}
		const css = style ? `document.head.appendChild(document.createElement("style")).textContent=${JSON.stringify(style.source)};\n` : "";
		await writeFile(path.join(dir, `${id}.gz`), gzipSync(css + script.code));
	}
	await waitForBuilds([bundle({ id: "reader", name: "opiReader", entry: "reader.tsx" }), ...renderers.map(bundle)]);
}
