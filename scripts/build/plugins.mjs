import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

function replaceExpected(source, before, after, count, file) {
	const parts = source.split(before);
	if (parts.length !== count + 1) throw new Error(`Upstream build adapter no longer matches: ${file} (${before})`);
	return parts.join(after);
}

/** 适配依赖资源路径和加载时机，不改写 Pi 模块。升级依赖时严格检查文本匹配。 */
export function runtimePlugin() {
	return {
		name: "opi-runtime-assets",
		setup(build) {
			build.config.define = { OPI_PACKAGED: JSON.stringify(build.config.target === "node" ? "directory" : "binary"), ...build.config.define };
			// UMD 工厂中的相对 require 无法在 Node 单文件产物中解析。
			build.onResolve({ filter: /^jsonc-parser$/ }, () => ({ path: require.resolve("jsonc-parser/lib/esm/main.js") }));
			build.onLoad({ filter: /[\\/]@napi-rs[\\/]canvas[\\/]js-binding\.js$/ }, () => ({
				contents: `module.exports = require(process.env.PI_OPI_RESOURCE_DIR + "/native/canvas.node");`,
				loader: "js",
			}));
			build.onLoad({ filter: /[\\/]photon-node[\\/]photon_rs\.js$/ }, async ({ path }) => ({
				contents: replaceExpected(await readFile(path, "utf8"),
					"require('path').join(__dirname, 'photon_rs_bg.wasm')",
					'process.env.PI_OPI_RESOURCE_DIR + "/wasm/photon_rs_bg.wasm"', 1, path),
				loader: "js",
			}));
			build.onLoad({ filter: /[\\/]pdfjs-dist[\\/]legacy[\\/]build[\\/]pdf\.mjs$/ }, async ({ path }) => {
				const source = replaceExpected(await readFile(path, "utf8"),
					'process.type !== "browser"', 'process.type !== "browser" && process.type !== "utility"', 1, path);
				const body = replaceExpected(source, 'require("@napi-rs/canvas")', "opiCanvas", 2, path);
				return { contents: 'import * as opiCanvas from "@napi-rs/canvas";\n' + body, loader: "js" };
			});
		},
	};
}
