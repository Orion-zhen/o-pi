import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { hostPlatform, resolvePlatform, supportedPlatforms } from "./build/platform.mjs";

const { values, positionals } = parseArgs({
	args: process.argv.slice(2),
	options: { dir: { type: "boolean" }, level: { type: "string" }, help: { type: "boolean" }, target: { type: "string" } },
	allowPositionals: true,
});
const tar = positionals[0] === "tar";
if (tar) positionals.shift();
if (values.help) {
	console.log(`bun scripts/build.mjs [tar] [web desktop tui remote-worker] [--target <platform>] [--dir | --level <1-22>]
默认构建 Web、Desktop 和 TUI。仅指定 --target 时构建 Web。
remote-worker 单独构建。
平台: ${supportedPlatforms.join(", ")}
tar 使用系统运行时，输出 .tar.zst。仅 tar 支持 --dir（跳过压缩）或 --level <1-22>（zstd 压缩等级）。`);
	process.exit(0);
}
const applications = ["web", "desktop", "tui"];
const targets = positionals.length === 0 ? (values.target === undefined ? applications : ["web"]) : [...new Set(positionals)];
for (const target of targets) {
	if (!applications.includes(target) && target !== "remote-worker") throw new Error(`未知构建目标: ${target}`);
}
if (values.dir && !tar) throw new Error("--dir 仅用于 tar 命令。");
const level = values.level;
if (level !== undefined) {
	if (!tar || values.dir) throw new Error("--level 仅用于 tar 压缩，不能与 --dir 同用。");
	if (!/^\d+$/.test(level) || Number(level) < 1 || Number(level) > 22) throw new Error("--level 需要 1 至 22 的整数。");
}
const platform = values.target === undefined ? hostPlatform() : resolvePlatform(values.target);
if (targets.includes("desktop")) {
	if (platform.libc === "musl") throw new Error("Electron 不支持 Linux musl，请使用 linux-x64 或 linux-arm64。");
	if (!tar && platform.os === "darwin" && process.platform !== "darwin") {
		throw new Error("macOS 桌面安装包需在 macOS 上构建。使用 tar:desktop 可分发应用目录。");
	}
	if (!tar && platform.os === "linux" && process.platform === "win32") {
		throw new Error("Linux 桌面安装包需在 Linux 或 macOS 上构建。");
	}
}

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = path.join(root, "dist");
await mkdir(dist, { recursive: true });
const staging = await mkdtemp(path.join(dist, ".build-"));
try {
	let gui;
	for (const target of targets) {
		const needsGui = target === "desktop" || target === "web";
		if (needsGui && gui === undefined) {
			gui = path.join(staging, "gui");
			const { build } = await import("vite");
			await build({ configFile: path.join(root, "vite.gui.config.ts"), build: { outDir: gui } });
		}
		const ui = needsGui ? gui : undefined;
		const name = target === "tui" ? "opi" : `opi-${target}`;
		const output = path.join(dist, ...(values.target === undefined ? [] : [platform.name]), target);
		if (tar || target === "desktop") {
			const work = path.join(staging, target);
			const appDir = path.join(work, "app");
			await mkdir(output, { recursive: true });
			const { buildApp } = await import("./build/app.mjs");
			await buildApp({ root, staging: work, appDir, target, platform, ui });
			if (tar) {
				const { publishTar } = await import("./build/tar.mjs");
				await publishTar({ appDir, target, name, platform, output, level: level === undefined ? undefined : Number(level), directoryOnly: values.dir === true });
			} else {
				const { packageDesktop } = await import("./build/desktop.mjs");
				await packageDesktop({ appDir, platform, output });
			}
		} else {
			const { buildBinary } = await import("./build/bun.mjs");
			await buildBinary({ root, target, name, staging: path.join(staging, target), ui, platform, output });
		}
	}
} finally {
	await rm(staging, { recursive: true, force: true });
}
