import { fileURLToPath } from "node:url";
import { runtimePlugin } from "./plugins.mjs";

export function appWorkers() {
	return [
		["image-resize-worker", fileURLToPath(new URL("../../src/harness/platform/media/image/image-resize-worker.ts", import.meta.url))],
		["codemode-worker", fileURLToPath(import.meta.resolve("@earendil-works/pi-codemode/worker"))],
	];
}

export async function bundle(entry, target, options) {
	const result = await Bun.build({ entrypoints: [entry], target, minify: true, plugins: [runtimePlugin()], ...options });
	if (result.outputs.length !== 1) throw new Error(`Unexpected outputs: ${entry}`);
	return result.outputs[0];
}
