import "./environment.ts";
import { EventEmitter } from "node:events";
import { applyAgentDirArg } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/cli/agent-dir-arg.js";
import type { CliExtensions } from "../remote-workspaces/cli/run.ts";
import { availableRemoteProtocols, remoteProtocols } from "../remote-workspaces/connections/registry.ts";

export async function runPiCli(extensions: CliExtensions = {
	load: async profile => (await import("../extensions/index.ts")).createHarnessExtensions(profile),
}): Promise<void> {
	EventEmitter.defaultMaxListeners = 20;
	process.emitWarning = () => {};
	const profile = applyAgentDirArg(process.argv.slice(2));
	if (profile.kind === "error") {
		console.error(`Error: ${profile.message}`);
		process.exitCode = 1;
		return;
	}
	const { args } = profile;
	if (["install", "remove", "uninstall", "update", "list", "config"].includes(args[0] ?? "")) {
		console.error("opi does not manage Pi packages. Update opi from its source repository.");
		process.exitCode = 1;
		return;
	}
	const { main, parseArgs } = await import("@earendil-works/pi-coding-agent");
	const parsed = parseArgs(args);
	if (parsed.help) {
		for (const { name, cliSyntax, cliHelp } of availableRemoteProtocols(process.platform)) console.log(`  --${name} ${cliSyntax}   ${cliHelp}`);
	}
	if (parsed.version || parsed.export) return main(args);
	const requested = remoteProtocols.filter(protocol => parsed.unknownFlags.has(protocol.name));
	for (const protocol of requested) {
		const value = parsed.unknownFlags.get(protocol.name);
		if (value === undefined || parsed.help || parsed.listModels !== undefined) continue;
		try {
			if (requested.length > 1) throw new Error("Choose one remote workspace: --ssh or --wsl.");
			const { runRemoteCli } = await import("../remote-workspaces/cli/run.ts");
			await runRemoteCli(args, parsed, protocol.parseCli(value), extensions);
		} catch (error) {
			console.error(error instanceof Error ? error.message : error);
			process.exitCode = 1;
		}
		return;
	}
	await main(args, { extensionFactories: parsed.noExtensions ? [] : await extensions.load({ startup: parsed }) });
}
