import "./environment.ts";
import { EventEmitter } from "node:events";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { applyAgentDirArg } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/cli/agent-dir-arg.js";
import type { ExtensionProfile } from "../extensions/index.ts";
import { SSH_TARGET_SYNTAX } from "../ssh/target.ts";
import type { SshWorkspace } from "../ssh/workspace.ts";
import type { ProjectSkillIndex } from "../skill-context/types.ts";

export type CliSshWorkspace = Pick<SshWorkspace, "host" | "root" | "worktreeGit"> & { project?: ProjectSkillIndex | undefined };

export type LoadExtensions = (profile: ExtensionProfile, display?: CliSshWorkspace) => Promise<InlineExtension[]>;

const loadHarnessExtensions: LoadExtensions = async profile => (await import("../extensions/index.ts")).createHarnessExtensions(profile);

export async function runPiCli(loadExtensions = loadHarnessExtensions): Promise<void> {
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
	if (parsed.help) console.log(`  --ssh ${SSH_TARGET_SYNTAX}   Use an OpenSSH host alias (paths relative to remote $HOME unless absolute)`);
	if (parsed.version || parsed.export) return main(args);
	const ssh = parsed.unknownFlags.get("ssh");
	if (ssh !== undefined && !parsed.help && parsed.listModels === undefined) {
		try {
			const { runSshCli } = await import("../ssh/cli.ts");
			await runSshCli(args, parsed, ssh, loadExtensions);
		} catch (error) {
			console.error(error instanceof Error ? error.message : error);
			process.exitCode = 1;
		}
		return;
	}
	await main(args, { extensionFactories: parsed.noExtensions ? [] : await loadExtensions({ startup: parsed }) });
}
