#!/usr/bin/env bun
import { childRole, runChildProcess } from "../harness/runtime/child-entry.ts";
import { bindRemoteTui } from "./shell/extension.ts";

process.title = "opi";
const role = childRole();
if (role) await runChildProcess(role);
else {
	const { runPiCli } = await import("../harness/runtime/cli.ts");
	await runPiCli({
		load: async (...args) => (await import("./extensions.ts")).createTuiExtensions(...args),
		bindRemote: bindRemoteTui,
	});
}
