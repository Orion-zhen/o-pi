import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const install = promisify(execFile);

export async function resolveCanvas(platform, directory) {
	const spec = `@napi-rs/canvas-${platform.nativeSuffix}`;
	if (platform.isHost) return require.resolve(spec);

	const { optionalDependencies } = JSON.parse(await readFile(require.resolve("@napi-rs/canvas/package.json"), "utf8"));
	const version = optionalDependencies[spec];
	if (!version) throw new Error(`@napi-rs/canvas 未提供 ${platform.name} 的预编译包`);
	await mkdir(directory, { recursive: true });
	const manifest = path.join(directory, "package.json");
	await writeFile(manifest, JSON.stringify({ private: true, dependencies: { [spec]: version } }));
	console.log(`Installing ${spec}`);
	await install(process.execPath, ["install", "--no-save", "--ignore-scripts", "--os", platform.os, "--cpu", platform.arch], { cwd: directory });
	return createRequire(manifest).resolve(spec);
}
