import { mkdir, mkdtempDisposable } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { buildApp } from "./build/app.mjs";
import { guiAssets, localAssets, sharedAssets, withWorkers, writeAssets } from "./build/assets.mjs";
import { buildBinary } from "./build/bun.mjs";
import { waitForBuilds } from "./build/parallel.ts";
import { resolvePlatform, supportedPlatforms } from "./build/platform.mjs";
import { publishArchive, publishDirectory, writeLauncher } from "./build/tar.mjs";

const { values, positionals } = parseArgs({
	args: process.argv.slice(2),
	options: { dir: { type: "boolean" }, level: { type: "string" }, help: { type: "boolean" }, target: { type: "string" } },
	allowPositionals: true,
});
if (values.help) {
	console.log(`bun scripts/build.mjs [tar] [gui web desktop tui remote-worker] [--target <platform>] [--dir | --level <1-22>]
默认构建 Web、Desktop 和 TUI。仅指定 --target 时构建 Web。
非 tar 构建可指定 gui 保留前端和离线阅读器目录。
remote-worker 单独构建。
平台: ${supportedPlatforms.join(", ")}
tar 使用系统运行时，输出 .tar.zst。仅 tar 支持 --dir（跳过压缩）或 --level <1-22>（zstd 压缩等级）。`);
	process.exit(0);
}
const tar = positionals[0] === "tar";
if (tar) positionals.shift();
const applications = ["web", "desktop", "tui"];
const defaults = values.target === undefined ? applications : ["web"];
const targets = new Set(positionals.length ? positionals : defaults);
const keepGui = targets.delete("gui");
if (keepGui && tar) throw new Error("tar 不支持 gui 目标。");
for (const target of targets) {
	if (!applications.includes(target) && target !== "remote-worker") throw new Error(`未知构建目标: ${target}`);
}
if (values.dir && !tar) throw new Error("--dir 仅用于 tar 命令。");
const level = values.level === undefined ? undefined : Number(values.level);
if (level !== undefined) {
	if (!tar || values.dir) throw new Error("--level 仅用于 tar 压缩，不能与 --dir 同用。");
	if (!/^\d+$/.test(values.level) || level < 1 || level > 22) throw new Error("--level 需要 1 至 22 的整数。");
}
const platform = resolvePlatform(values.target);
const desktop = targets.has("desktop");
if (desktop && platform.musl) throw new Error("Electron 不支持 Linux musl，请使用 linux-x64 或 linux-arm64。");
if (desktop && !tar) {
	if (platform.os === "darwin" && process.platform !== "darwin") {
		throw new Error("macOS 桌面安装包需在 macOS 上构建。使用 tar:desktop 可分发应用目录。");
	}
	if (platform.os === "linux" && process.platform === "win32") throw new Error("Linux 桌面安装包需在 Linux 或 macOS 上构建。");
}

const root = path.resolve(import.meta.dirname, "..");
const dist = path.join(root, "dist", values.target === undefined ? "" : platform.name);
const needsGui = desktop || targets.has("web");

async function prepareGui(dir) {
	if (!keepGui && !needsGui) return;
	const { buildGui } = await import("./build/gui.ts");
	await buildGui(dir, dist);
	if (needsGui) return guiAssets(dir);
}

async function buildDirectory(job, assets) {
	const appDir = path.join(job.staging, "app");
	const app = { ...job, appDir };
	await mkdir(job.output, { recursive: true });
	await writeAssets(assets, job.target, appDir);
	await buildApp(app);
	return app;
}

async function buildArchives(jobs, assets) {
	const publish = values.dir ? publishDirectory : publishArchive;
	const node = await withWorkers(assets, "node");
	for (const job of jobs) {
		const app = await buildDirectory(job, node);
		await writeLauncher(app);
		await publish(app, level);
	}
}

async function packageDesktop({ appDir, output }) {
	const script = path.join(import.meta.dirname, "build/desktop.mjs");
	const installer = Bun.spawn([process.execPath, script, appDir, platform.os, platform.arch, output], { stdout: "inherit", stderr: "inherit" });
	const code = await installer.exited;
	if (code !== 0) throw new Error(`桌面安装包构建失败: ${code}`);
}

async function buildBinaries(jobs, assets) {
	if (!jobs.length) return;
	const bun = await withWorkers(assets, "bun");
	// Bun 在当前目录留下 .bun-build 文件。等并行的 GUI 构建结束后再切换目录。
	await assets.gui;
	const cwd = process.cwd();
	for (const job of jobs) {
		const resources = await writeAssets(bun, job.target, job.staging);
		process.chdir(job.staging);
		try {
			await buildBinary({ ...job, resources });
		} finally {
			process.chdir(cwd);
		}
	}
}

async function buildApps(staging, gui) {
	const job = target => ({
		target, root, platform,
		name: target === "tui" ? "opi" : `opi-${target}`,
		staging: path.join(staging, target),
		output: path.join(dist, target),
	});
	const shared = await sharedAssets(root, staging, platform);
	const local = applications.some(target => targets.has(target)) ? await localAssets(root, platform) : [];
	const assets = { root, shared, local, gui };
	if (tar) return buildArchives(Array.from(targets, job), assets);

	const binaries = [...targets].filter(target => target !== "desktop").map(job);
	if (!desktop) return buildBinaries(binaries, assets);

	// 先启动独立安装包进程，避免 Bun 单文件编译阻塞打包。
	const node = await withWorkers(assets, "node");
	const app = await buildDirectory(job("desktop"), node);
	await waitForBuilds([packageDesktop(app), buildBinaries(binaries, assets)]);
}

if (!targets.size) {
	await prepareGui(dist);
} else {
	await mkdir(dist, { recursive: true });
	await using staging = await mkdtempDisposable(path.join(dist, ".build-"));
	const gui = prepareGui(keepGui ? dist : staging.path);
	await waitForBuilds([gui, buildApps(staging.path, gui)]);
}
