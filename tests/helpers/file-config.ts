import { FileToolsConfigProvider } from "../../src/harness/file-tools/config.ts";
import { isFailed } from "../../src/harness/file-tools/shared/result.ts";

export async function fileConfig(cwd?: string) {
	const config = await new FileToolsConfigProvider().load(cwd);
	if (isFailed(config)) throw new Error(config.error.message);
	return config;
}
