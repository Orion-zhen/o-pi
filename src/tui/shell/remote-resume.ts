import { SessionManager, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { formatResumeCommand, getProgramResumeCommand } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/interactive-mode.js";

function quoteArgument(value: string): string {
	if (/^[\w./:@-]+$/u.test(value)) return value;
	const escaped = process.platform === "win32" ? value.replace(/['‘’‚‛]/gu, "'$&") : value.replaceAll("'", "'\\''");
	return `'${escaped}'`;
}

/** SDK 退出时直接向 stdout 写入续聊命令，未提供格式化钩子。只替换本次退出的那一行。 */
export function bindRemoteResumeHint(manager: ExtensionContext["sessionManager"], targetArgs: string[], resumeFlags: string[]) {
	if (!(manager instanceof SessionManager)) throw new TypeError("Remote resume hint requires a Pi SessionManager");
	const sdkCommand = formatResumeCommand(manager);
	const argv = getProgramResumeCommand(manager, [])?.argv;
	if (!sdkCommand || !argv) return;
	const suffix = `\n${sdkCommand}\n`;
	const command = ["opi", ...targetArgs, ...argv.slice(1), ...resumeFlags].map(quoteArgument).join(" ");
	const stdout = process.stdout;
	const write = stdout.write;
	const replace: typeof write = function (chunk, ...args) {
		if (typeof chunk === "string" && chunk.endsWith(suffix)) {
			stdout.write = write;
			chunk = `${chunk.slice(0, -suffix.length)}\n${command}\n`;
		}
		return Reflect.apply(write, stdout, [chunk, ...args]);
	};
	stdout.write = replace;
	return () => { if (stdout.write === replace) stdout.write = write; };
}
