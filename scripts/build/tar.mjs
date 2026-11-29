import { execFile } from "node:child_process";
import { rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { packagedBunFlags } from "../../src/harness/runtime/invocation.ts";

const archive = promisify(execFile);

export async function publishTar({ appDir, target, platform, output, level, directoryOnly }) {
	const name = target === "tui" ? "opi" : `opi-${target}`;
	const desktop = target === "desktop";
	const runtimes = desktop ? ["electron"] : ["node", "bun"];
	const entry = desktop ? "." : "main.mjs";
	const command = runtime => runtime === "bun" ? [runtime, ...packagedBunFlags(platform.os)].join(" ") : runtime;
	const missing = `${name} requires ${runtimes.join(" or ")} in PATH`;
	if (platform.os === "win32") {
		await writeFile(path.join(appDir, `${name}.cmd`), ["@echo off", ...runtimes.flatMap(runtime => [
			`where ${runtime} >nul 2>nul`, `if not errorlevel 1 goto ${runtime}`,
		]), `echo ${missing} 1>&2`, "exit /b 127", ...runtimes.flatMap(runtime => [
			`:${runtime}`, `${command(runtime)} "%~dp0${entry}" %*`, "exit /b %errorlevel%",
		]), ""].join("\r\n"));
	} else {
		await writeFile(path.join(appDir, name), `#!/bin/sh
set -eu
self=$(command -p realpath "$0")
${runtimes.map(runtime => `if command -v ${runtime} >/dev/null 2>&1; then exec ${command(runtime)} "\${self%/*}/${entry}" "$@"; fi`).join("\n")}
echo '${missing}' >&2
exit 127
`, { mode: 0o755 });
	}
	if (directoryOnly) {
		const dest = path.join(output, "app");
		await rm(dest, { force: true, recursive: true });
		await rename(appDir, dest);
		console.log(`Built ${dest}`);
	} else {
		const filename = `${name}-${platform.name}.tar.zst`;
		const temporary = path.join(path.dirname(appDir), filename);
		const compressor = ["--use-compress-program=zstd -T0 --auto-threads=logical"];
		if (level > 19) compressor.push("--ultra");
		if (level !== undefined) compressor.push(`-${level}`);
		await archive("tar", [compressor.join(" "), "-cf", temporary, "-C", path.dirname(appDir), path.basename(appDir)]);
		await rename(temporary, path.join(output, filename));
		console.log(`Built ${path.join(output, filename)}`);
	}
}
