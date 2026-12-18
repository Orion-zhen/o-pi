import { execFile } from "node:child_process";
import { rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { packagedBunFlags } from "../../src/harness/platform/process/invocation.ts";

const archive = promisify(execFile);

function windowsLauncher(commands, entry, missing) {
	const lines = ["@echo off"];
	for (const [runtime] of commands) lines.push(`where ${runtime} >nul 2>nul`, `if not errorlevel 1 goto ${runtime}`);
	lines.push(`echo ${missing} 1>&2`, "exit /b 127");
	for (const [runtime, command] of commands) lines.push(`:${runtime}`, `${command} "%~dp0${entry}" %*`, "exit /b %errorlevel%");
	return lines.join("\r\n") + "\r\n";
}

function unixLauncher(commands, entry, missing) {
	const lines = ["#!/bin/sh", "set -eu", 'self=$(command -p realpath "$0")'];
	for (const [runtime, command] of commands) {
		lines.push(`if command -v ${runtime} >/dev/null 2>&1; then exec ${command} "\${self%/*}/${entry}" "$@"; fi`);
	}
	lines.push(`echo '${missing}' >&2`, "exit 127");
	return lines.join("\n") + "\n";
}

export async function writeLauncher({ appDir, target, name, platform }) {
	const desktop = target === "desktop";
	const runtimes = desktop ? ["electron"] : target === "remote-worker" ? ["bun", "node"] : ["node", "bun"];
	const commands = runtimes.map(runtime => [runtime, runtime === "bun" ? [runtime, ...packagedBunFlags(platform.os)].join(" ") : runtime]);
	const entry = desktop ? "." : "main.mjs";
	const missing = `${name} requires ${runtimes.join(" or ")} in PATH`;
	if (platform.os === "win32") {
		await writeFile(path.join(appDir, `${name}.cmd`), windowsLauncher(commands, entry, missing));
	} else {
		await writeFile(path.join(appDir, name), unixLauncher(commands, entry, missing), { mode: 0o755 });
	}
}

export async function publishDirectory({ appDir, output }) {
	const dest = path.join(output, "app");
	await rm(dest, { force: true, recursive: true });
	await rename(appDir, dest);
	console.log(`Built ${dest}`);
}

export async function publishArchive({ appDir, name, platform, output }, level) {
	const filename = `${name}-${platform.name}.tar.zst`;
	const temporary = path.join(path.dirname(appDir), filename);
	const compressor = ["--use-compress-program=zstd -T0 --auto-threads=logical"];
	if (level > 19) compressor.push("--ultra");
	if (level !== undefined) compressor.push(`-${level}`);
	await archive("tar", [compressor.join(" "), "-cf", temporary, "-C", path.dirname(appDir), path.basename(appDir)]);
	const dest = path.join(output, filename);
	await rename(temporary, dest);
	console.log(`Built ${dest}`);
}
