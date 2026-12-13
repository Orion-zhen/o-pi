import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";

export interface TempDir {
	readonly path: string;
}

/** 为每个用例创建独立临时目录，并在用例结束后递归清理。 */
export function useTempDir(prefix: string): TempDir {
	let current: string | undefined;

	beforeEach(async () => {
		current = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
	});
	afterEach(async () => {
		// Windows 清理临时目录会短暂返回 ENOTEMPTY/EPERM，使用文件系统的有界重试。
		if (current !== undefined) await rm(current, { recursive: true, force: true, maxRetries: 3 });
		current = undefined;
	});

	return {
		get path() {
			if (current === undefined) throw new Error(`Temporary directory ${prefix} is unavailable outside a test.`);
			return current;
		},
	};
}

export function useTestHome() {
	const home = useTempDir("opi-home-");
	preserveEnv("HOME", "USERPROFILE");
	beforeEach(() => setTestHome(home.path));
	return home;
}

export function useTestConfigs() {
	const agent = useTempDir("opi-agent-");
	preserveEnv("PI_CODING_AGENT_DIR");
	beforeEach(async () => {
		process.env.PI_CODING_AGENT_DIR = agent.path;
		await mkdir(path.join(agent.path, "configs"));
	});
	return (name: string) => path.join(agent.path, "configs", `${name}.jsonc`);
}

/** 隔离会被用例改写的环境变量。 */
export function preserveEnv(...keys: string[]): void {
	let snapshot = new Map<string, string | undefined>();

	beforeEach(() => {
		snapshot = new Map(keys.map((key) => [key, process.env[key]]));
	});
	afterEach(() => {
		for (const [key, value] of snapshot) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});
}

/** 设置当前平台供 os.homedir() 使用的测试 home。 */
export function setTestHome(directory: string): void {
	process.env.HOME = directory;
	if (process.platform === "win32") process.env.USERPROFILE = directory;
}
