import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../src/harness/workspace/config/loader.ts";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isFailed } from "../../../../src/harness/tools/files/shared/result.ts";
import { FileToolsConfigProvider } from "../../../../src/harness/tools/files/config.ts";
import { useTestConfigs, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-file-config-");
const configFile = useTestConfigs();
let provider: FileToolsConfigProvider;
beforeEach(() => {
	provider = new FileToolsConfigProvider();
});
afterEach(() => provider.dispose());
const save = (config: unknown) => writeFile(configFile("file-tools"), JSON.stringify(config));
async function load(cwd = temp.path) {
	const result = await provider.load(cwd);
	if (isFailed(result)) throw new Error(result.error.message);
	return result;
}

describe("文件工具配置", () => {
	it("稀疏覆盖保留默认保护，配置更改和修复在后续调用生效", async () => {
		const defaults = await load();
		const { blocked_path } = readDefaultJsoncConfigSync<{ blocked_path: string[] }>(CONFIG_DEFINITIONS.fileTools);
		expect(defaults.filesystem.blockedPaths).toEqual(blocked_path);
		await save({ limits: { find_result_limit: 0 } });
		await expect(provider.load(temp.path)).resolves.toMatchObject({
			status: "failed", error: { code: "CONFIG_ERROR", details: { layer: "user", path: configFile("file-tools") } },
		});
		await save({ limits: { find_result_limit: 12 } });
		const updated = await load();
		expect(updated.limits).toEqual({ ...defaults.limits, find_result_limit: 12 });
		expect(updated.filesystem.blockedPaths).toEqual(blocked_path);
	});

	it("项目追加保护路径并覆盖限制，各工作区并发读取互不串用", async () => {
		await save({ blocked_path: ["user-block/"], ignored_path: ["user-ignore/"], limits: { write_max_file_bytes: 2048 } });
		const roots = ["a", "b"].map((name) => path.join(temp.path, name));
		await Promise.all(roots.map(async (root, index) => {
			const directory = path.join(root, ".pi/configs");
			await mkdir(directory, { recursive: true });
			await writeFile(path.join(directory, "file-tools.jsonc"), JSON.stringify({
				blocked_path: ["project-block/"], ignored_path: ["project-ignore/"],
				limits: { find_result_limit: index + 1 }, ignore: { builtin_profile: "performance" },
			}));
		}));
		const values = await Promise.all(roots.map(load));
		expect(values.map((value) => value.limits.find_result_limit)).toEqual([1, 2]);
		for (const value of values) expect(value).toMatchObject({
			filesystem: {
				blockedPaths: ["user-block/", "project-block/"],
				visibility: { ignoredPaths: ["user-ignore/", "project-ignore/"], ignore: { builtinProfile: "performance" } },
			},
			limits: { write_max_file_bytes: 2048 },
		});
	});

	it("用户范围读取本机用户配置，不应用项目覆盖", async () => {
		await save({ limits: { find_result_limit: 12 } });
		const project = path.join(temp.path, ".pi", "configs", "file-tools.jsonc");
		await mkdir(path.dirname(project), { recursive: true });
		await writeFile(project, "invalid JSONC");
		await expect(provider.load()).resolves.toMatchObject({ limits: { find_result_limit: 12 } });
		await expect(provider.load(temp.path)).resolves.toMatchObject({ status: "failed", error: { details: { path: project } } });
	});

	it("远端项目配置每次读取，与宿主用户配置合并", async () => {
		await save({ blocked_path: ["user"] });
		const local = path.join(temp.path, ".pi", "configs", "file-tools.jsonc");
		await mkdir(path.dirname(local), { recursive: true });
		await writeFile(local, "invalid JSONC");
		let content = '{"blocked_path":["remote"]}';
		const remote = async () => ({ path: "/workspace/.pi/configs/file-tools.jsonc", content });
		await expect(provider.load(remote)).resolves.toMatchObject({ filesystem: { blockedPaths: ["user", "remote"] } });
		content = "{}";
		await expect(provider.load(remote)).resolves.toMatchObject({ filesystem: { blockedPaths: ["user"] } });
	});

	it("最近的 .pi 决定项目层，项目可覆盖查找结果数量限制", async () => {
		await save({ blocked_path: ["user"], limits: { find_result_limit: 12 } });
		const configs = path.join(temp.path, ".pi/configs");
		await mkdir(configs, { recursive: true });
		await writeFile(path.join(configs, "file-tools.jsonc"), JSON.stringify({ blocked_path: ["project"], limits: { find_result_limit: 1 } }));
		const subdirectory = path.join(temp.path, "sub");
		await mkdir(subdirectory);
		expect(await provider.load(subdirectory)).toMatchObject({ filesystem: { blockedPaths: ["user", "project"] }, limits: { find_result_limit: 1 } });
		await mkdir(path.join(subdirectory, ".pi"));
		expect(await provider.load(subdirectory)).toMatchObject({ filesystem: { blockedPaths: ["user"] }, limits: { find_result_limit: 12 } });
	});

	it.each(["piignore", "gitignore", "git_tracked_files_bypass"])("项目不能改写用户开关 %s", async (field) => {
		await save({ ignore: { [field]: false } });
		const project = path.join(temp.path, ".pi", "configs", "file-tools.jsonc");
		await mkdir(path.dirname(project), { recursive: true });
		await writeFile(project, JSON.stringify({ ignore: { [field]: true } }));
		await expect(provider.load(temp.path)).resolves.toMatchObject({
			status: "failed", error: { details: { path: project, fields: [`ignore.${field}`] } },
		});
	});
});
