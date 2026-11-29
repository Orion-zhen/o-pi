import type { LocalFileTools } from "../../src/harness/file-tools/pi/local-tools.ts";
import type { FileToolsHostOpenOptions } from "../../src/harness/file-tools/runtime/host.ts";
import { presentFileResult } from "../../src/harness/file-tools/pi/present.ts";
import type { FileCall } from "../../src/harness/file-tools/pi/calls.ts";
import { fileConfig } from "./file-config.ts";

export async function invokeFile<C extends FileCall>(call: C, { host, ...options }: Omit<FileToolsHostOpenOptions, "config"> & { host: LocalFileTools }) {
	return presentFileResult<C[0]>(call[0], await host.execute(call, { ...options, config: await fileConfig(options.cwd) }));
}
