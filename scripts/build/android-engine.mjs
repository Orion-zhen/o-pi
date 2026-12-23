import { mkdir, mkdtempDisposable } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { localAssets, sharedAssets, withWorkers, writeAssets } from "./assets.mjs";
import { bundle } from "./bundle.mjs";
import { publishDirectory } from "./tar.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const { values, positionals } = parseArgs({ options: { gui: { type: "boolean" } }, allowPositionals: true });
const output = path.resolve(positionals[0]);
await mkdir(output, { recursive: true });
await using staging = await mkdtempDisposable(path.join(output, ".build-"));
const appDir = path.join(staging.path, "app");
const platform = { os: "android" };
const shared = await sharedAssets(root, staging.path, platform);
const local = await localAssets(root, platform);
await writeAssets(await withWorkers({ root, shared, local }, "node"), "android", appDir);
const oauthPage = path.join(root, "src/android/oauth-page.ts");
const entry = await bundle(path.join(root, "src/android/engine.ts"), "node", {
	define: { OPI_PACKAGED: '"embedded"' },
	plugins: [{
		name: "android-oauth-page",
		setup(build) {
			// SDK 和 MCP 共用回调页，Android 只替换成功页。
			build.onResolve({ filter: /\/utils\/oauth-page(\.js)?$/ }, ({ importer }) => {
				if (importer !== oauthPage) return { path: oauthPage };
			});
		},
	}],
});
await Bun.write(path.join(appDir, "engine.mjs"), entry);
await Bun.write(path.join(appDir, "package.json"), JSON.stringify({ type: "module" }));
await publishDirectory({ appDir, output });
if (values.gui) {
	const { buildGui } = await import("./gui.ts");
	await buildGui(output, path.join(root, "dist/android"), "android");
}
