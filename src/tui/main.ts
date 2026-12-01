#!/usr/bin/env bun
import { runChildProcess } from "../harness/runtime/child-entry.ts";
import { bindRemoteTui } from "./shell/extension.ts";

process.title = "opi";
if (!(await runChildProcess())) {
	const { runPiCli } = await import("../harness/runtime/cli.ts");
	await runPiCli({
		load: async (...args) => (await import("./extensions.ts")).createTuiExtensions(...args),
		bindRemote: bindRemoteTui,
	});
}
