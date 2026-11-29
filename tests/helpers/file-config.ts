import { FileToolsConfigProvider } from "../../src/harness/file-tools/config.ts";
import type { FileToolsHost, FileToolsHostOpenOptions } from "../../src/harness/file-tools/runtime/host.ts";
import { isFailed } from "../../src/harness/file-tools/shared/result.ts";

export async function fileConfig(cwd?: string) {
	const config = await new FileToolsConfigProvider().load(cwd);
	if (isFailed(config)) throw new Error(config.error.message);
	return config;
}

export async function openTestFiles(host: FileToolsHost, options: Omit<FileToolsHostOpenOptions, "config">) {
	return host.open({ ...options, config: await fileConfig(options.cwd) });
}
