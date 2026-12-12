import { gzipSync } from "node:zlib";
import { build, type AliasOptions } from "vite";
import tailwindcss from "@tailwindcss/vite";

// 将按需加载的公式和图表也打进同一脚本，离线打开时没有外部请求。
export async function buildReader(root: string, alias: AliasOptions) {
	const result = await build({
		configFile: false, root, define: { "process.env.NODE_ENV": JSON.stringify("production") }, plugins: [tailwindcss()], resolve: { alias },
		build: {
			write: false, reportCompressedSize: false,
			lib: { entry: "reader.tsx", formats: ["iife"], name: "opiReader" },
			rolldownOptions: { checks: { moduleLevelDirective: false }, output: { codeSplitting: false } },
		},
	});
	const output = Array.isArray(result) && result[0]?.output;
	if (!output) throw new Error("缺少阅读器构建产物");
	const script = output.find(item => item.type === "chunk");
	const style = output.find(item => item.type === "asset" && item.fileName.endsWith(".css"));
	if (!script || style?.type !== "asset" || output.length !== 2) throw new Error("阅读器必须只包含一个脚本和一份样式");
	return gzipSync(`document.head.appendChild(document.createElement("style")).textContent=${JSON.stringify(style.source)};\n${script.code}`);
}
