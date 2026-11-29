import { main, parseArgs, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { applyAgentDirArg } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/cli/agent-dir-arg.js";
import type { ExtensionProfile } from "../extensions/index.ts";
import { SSH_TARGET_SYNTAX } from "../ssh/target.ts";

export type LoadExtensions = (profile: ExtensionProfile) => Promise<InlineExtension[]>;

export async function runPiCli(loadExtensions: LoadExtensions): Promise<void> {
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
	const parsed = parseArgs(args);
	const ssh = parsed.unknownFlags.get("ssh");
	// 宿主上的帮助、模型目录和会话导出不需要建立 SSH 连接。
	if (ssh !== undefined && !parsed.help && !parsed.version && parsed.listModels === undefined && !parsed.export) {
		try {
			const { runSshCli } = await import("../ssh/cli.ts");
			await runSshCli(args, parsed, ssh, loadExtensions);
		} catch (error) {
			console.error(error instanceof Error ? error.message : error);
			process.exitCode = 1;
		}
		return;
	}
	if (parsed.help) console.log(`  --ssh ${SSH_TARGET_SYNTAX}   Use an OpenSSH host alias (paths relative to remote $HOME unless absolute)`);
	await main(args, { extensionFactories: parsed.noExtensions ? [] : await loadExtensions({ startup: parsed }) });
}
