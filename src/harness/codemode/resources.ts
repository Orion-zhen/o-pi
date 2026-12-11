import { createRequire } from "node:module";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { installationRoot, packaging } from "../runtime/paths.ts";

export function getQuickJSWasmPath() {
	return packaging === "source" ? createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm") : join(installationRoot(), "wasm/quickjs.wasm");
}

let worker: URL | undefined;
export function getCodemodeWorkerSpecifier() {
	if (packaging === "binary") return "./src/extensions/codemode/worker.ts";
	if (packaging === "directory") {
		// 正在运行的进程不受安装目录替换影响。
		worker ??= new URL(`data:text/javascript;base64,${readFileSync(join(installationRoot(), "../codemode-worker.js")).toString("base64")}`);
		return worker;
	}
	return undefined;
}
