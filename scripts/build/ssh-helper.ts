import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

/** Bun 宏在构建时嵌入远端模块，目标机不读取源码树或安装依赖。 */
export function sshHelperModule(): string {
	const entry = fileURLToPath(new URL("../../src/harness/ssh/transport/helper.ts", import.meta.url));
	const { outputFiles: [js] } = buildSync({ entryPoints: [entry], bundle: true, write: false, platform: "node", format: "esm", target: "node18", minify: true });
	if (!js) throw new Error("Missing SSH helper output");
	return `data:text/javascript;base64,${Buffer.from(js.contents).toString("base64")}`;
}
