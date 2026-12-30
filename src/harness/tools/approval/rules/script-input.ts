import type { ShellArg, ShellArgv } from "../types.ts";

type ScriptInput = { kind: "stdin" } | { kind: "none" } | { kind: "inline" | "file"; value: ShellArg };
const interpreter = /^(?:python(?:[23](?:\.\d+)?)?|node|nodejs|ruby|perl|php|bun|deno)$/u;
const shell = /^(?:sh|bash|dash|ksh|zsh|fish)$/u;
const decodeCall = /\b(?:b64decode|atob)\s*\(|\bBuffer\.from\s*\([^)]*,\s*['"]base64['"]/u;

/** 脚本位置一旦确定，后续参数都属于脚本。 */
export function scriptInput([program, ...args]: ShellArgv): ScriptInput | undefined {
	const name = program.toLowerCase().replace(/\.exe$/u, "");
	if (name === "pwsh" || name === "powershell") {
		const index = args.findIndex(arg => typeof arg === "string" && /^-(?:c|command|f|file)$/iu.test(arg));
		return { kind: index >= 0 && args[index + 1] === "-" ? "stdin" : "none" };
	}
	if (name === "eval") return args[0] === undefined ? undefined : { kind: "inline", value: args[0] };
	const isInterpreter = interpreter.test(name);
	if (!isInterpreter && !shell.test(name) && name !== "source" && name !== ".") return;
	const explicit = name === "bun" || name === "deno";
	if (explicit && args[0] === "run") args.shift();
	for (const [index, arg] of args.entries()) {
		if (arg === "-" && isInterpreter) return { kind: "stdin" };
		if (typeof arg !== "string" || !arg.startsWith("-")) return { kind: "file", value: arg };
		if (/^-(?:V|h|-version|-help)$/u.test(arg)) return;
		if ((name === "node" || name === "nodejs") && /^(?:-v|-c|--check|-p|--print)$/u.test(arg)) return;
		if (name.startsWith("python") && arg.startsWith("-m")) return;
		if (/^(?:-[a-z]*c|-e|--eval|-r)$/u.test(arg)) {
			const code = args[index + 1];
			return code === undefined ? undefined : { kind: "inline", value: code };
		}
		if (/^-[cmep]|^--(?:eval|print)/u.test(arg)) return;
	}
	if (isInterpreter && !explicit) return { kind: "stdin" };
}

export function scriptFact(input: ScriptInput | undefined) {
	if (!input || !("value" in input)) return;
	const { value } = input;
	if (typeof value !== "string") {
		const download = input.kind === "file" ? /^<\(\s*(?:curl|wget)\s/u : /^"?\$\(\s*(?:curl|wget)\s/u;
		if (download.test(value.source)) return "shell.run-downloaded-script";
	} else if (input.kind === "inline" && /\b(?:exec|eval)\s*\(/u.test(value) && decodeCall.test(value)) {
		return "shell.run-encoded-command";
	}
}
