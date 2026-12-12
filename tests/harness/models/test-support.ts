import { afterEach, beforeEach, vi } from "vitest";

import { preserveEnv, setTestHome, useTempDir, type TempDir } from "../../helpers/lifecycle.ts";

/** 为 provider 测试统一隔离 HOME、配置目录和 Vitest 全局 mock。 */
export function useModelServicesTestSetup(): TempDir {
	const temp = useTempDir("o-pi-models-");
	preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");

	beforeEach(() => {
		setTestHome(temp.path);
		process.env.PI_CODING_AGENT_DIR = temp.path;
		process.env.PI_OFFLINE = "1";
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
	});

	return temp;
}
