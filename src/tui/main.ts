#!/usr/bin/env bun
import { childRole, runChildProcess } from "../harness/runtime/child-entry.ts";
import { initializeApplication, takeAgentDirArg } from "../harness/runtime/initialize.ts";
import { parseArgs } from "../harness/runtime/args.ts";
import { availableRemoteProtocols } from "../harness/remote-workspaces/connections/registry.ts";
import { PI_BASELINE_VERSION } from "../harness/model-services/version.ts";

process.title = "opi";
const role = childRole();
if (role) await runChildProcess(role);
else await main().catch(error => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});

async function main() {
	process.emitWarning = () => {};
	const profile = takeAgentDirArg(process.argv.slice(2));
	if (profile.kind === "error") throw new Error(profile.message);
	const args = parseArgs(profile.args);
	for (const { type, message } of args.diagnostics) {
		if (type === "error") throw new Error(message);
		console.error(message);
	}
	if (args.version) return console.log(PI_BASELINE_VERSION);
	if (args.help) {
		console.log(`opi [options] [@file ...] [message ...]
  -p, --print                   Print the final response
  --provider NAME --model ID    Select model, --models LIST scopes cycling
  --thinking LEVEL --api-key KEY
  -c, --continue | -r, --resume | --session FILE_OR_ID | --fork FILE_OR_ID
  --session-dir DIR --session-id ID --no-session --name NAME
  --agent-dir DIR --approve --no-approve --offline
  --tools LIST --exclude-tools LIST --no-tools --no-builtin-tools --no-mcp
  --system-prompt TEXT_OR_FILE --append-system-prompt TEXT_OR_FILE --no-context-files
  --skill PATH --no-skills --prompt-template PATH --no-prompt-templates
  --theme PATH --use-theme NAME --no-themes --tui-mode regular|fullscreen
  --list-models [QUERY] --export FILE [OUTPUT] --verbose --version --help`);
		for (const p of availableRemoteProtocols(process.platform)) console.log(`  --${p.name} ${p.cliSyntax}   ${p.cliHelp}`);
		return;
	}
	if (args.offline) process.env.PI_OFFLINE = "1";
	await initializeApplication(profile.agentDir);
	const { runCli, printDisplay } = await import("../harness/runtime/cli.ts");
	const controller = new AbortController();
	const cancel = () => controller.abort();
	process.once("SIGTERM", cancel);
	process.once("SIGINT", cancel);
	args.print ||= !process.stdin.isTTY || !process.stdout.isTTY;
	const terminal = args.print || args.export || args.listModels ? undefined
		: (await import("./terminal.ts")).createTerminal(args, controller);
	try { await runCli(args, terminal ?? printDisplay, controller.signal); }
	finally {
		terminal?.stop();
		process.off("SIGTERM", cancel);
		process.off("SIGINT", cancel);
	}
}
