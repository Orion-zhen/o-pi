#!/usr/bin/env bun
import { runChildProcess } from "../harness/runtime/invocation.ts";

process.title = "opi";
if (!(await runChildProcess())) {
	const { runPiCli } = await import("../harness/runtime/cli.ts");
	await runPiCli(async (...args) => (await import("./extensions.ts")).createTuiExtensions(...args));
}
