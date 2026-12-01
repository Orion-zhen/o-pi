import type { LocalFileTools } from "../../src/harness/file-tools/pi/local-tools.ts";
import type { FileToolsHostOpenOptions } from "../../src/harness/file-tools/runtime/host.ts";
import { presentFileResult } from "../../src/harness/file-tools/pi/present.ts";
import type { FileCall } from "../../src/harness/file-tools/pi/calls.ts";
import { fileConfig } from "./file-config.ts";

type TestInvocation = Omit<FileToolsHostOpenOptions, "config"> & { host: LocalFileTools };

export async function executeFile<C extends FileCall>(call: C, { host, ...options }: TestInvocation) {
	return host.execute(call, { ...options, config: await fileConfig(options.cwd) });
}

export async function invokeFile<C extends FileCall>(call: C, options: TestInvocation) {
	return presentFileResult<C[0]>(call[0], await executeFile(call, options));
}
