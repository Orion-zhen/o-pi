import { execSync, spawnSync } from "child_process";
import { getShellConfig, SHELL_COMMAND_ENV_VAR } from "../../platform/process/shell-config.ts";

const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_VAR_NAME_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]*/;

type TemplatePart = { type: "literal"; value: string } | { type: "env"; name: string };

type ConfigValueReference = { type: "command"; command: string } | { type: "template"; parts: TemplatePart[] };

function appendLiteral(parts: TemplatePart[], value: string): void {
	if (!value) return;
	const previousPart = parts[parts.length - 1];
	if (previousPart?.type === "literal") {
		previousPart.value += value;
		return;
	}
	parts.push({ type: "literal", value });
}

function parseConfigValueTemplate(config: string): TemplatePart[] {
	const parts: TemplatePart[] = [];
	let index = 0;

	while (index < config.length) {
		const dollarIndex = config.indexOf("$", index);
		if (dollarIndex < 0) {
			appendLiteral(parts, config.slice(index));
			break;
		}

		appendLiteral(parts, config.slice(index, dollarIndex));
		const nextChar = config[dollarIndex + 1];

		if (nextChar === "$" || nextChar === "!") {
			appendLiteral(parts, nextChar);
			index = dollarIndex + 2;
			continue;
		}

		if (nextChar === "{") {
			const endIndex = config.indexOf("}", dollarIndex + 2);
			if (endIndex < 0) {
				appendLiteral(parts, "$");
				index = dollarIndex + 1;
				continue;
			}

			const name = config.slice(dollarIndex + 2, endIndex);
			if (ENV_VAR_NAME_RE.test(name)) {
				parts.push({ type: "env", name });
			} else {
				appendLiteral(parts, config.slice(dollarIndex, endIndex + 1));
			}
			index = endIndex + 1;
			continue;
		}

		const match = config.slice(dollarIndex + 1).match(ENV_VAR_NAME_PREFIX_RE);
		if (match) {
			parts.push({ type: "env", name: match[0] });
			index = dollarIndex + 1 + match[0].length;
			continue;
		}

		appendLiteral(parts, "$");
		index = dollarIndex + 1;
	}

	return parts;
}

function parseConfigValueReference(config: string): ConfigValueReference {
	if (config.startsWith("!")) {
		return { type: "command", command: config.slice(1) };
	}

	return { type: "template", parts: parseConfigValueTemplate(config) };
}

export function getConfigValueEnvVarNames(config: string): string[] {
	const reference = parseConfigValueReference(config);
	if (reference.type === "command") return [];
	const names = new Set<string>();
	for (const part of reference.parts) {
		if (part.type === "env") names.add(part.name);
	}
	return [...names];
}

function executeWithConfiguredShell(command: string): { executed: boolean; value: string | undefined } {
	try {
		const { shell, args, commandTransport } = getShellConfig();
		const transport = commandTransport ?? "argv";
		const commandFromStdin = transport === "stdin";
		const result = spawnSync(shell, transport === "argv" ? [...args, command] : args, {
			encoding: "utf-8",
			env: transport === "env" ? { ...process.env, [SHELL_COMMAND_ENV_VAR]: command } : undefined,
			input: commandFromStdin ? command : undefined,
			timeout: 10000,
			stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "ignore"],
			shell: false,
			windowsHide: true,
		});

		if (result.error) {
			const error = result.error as NodeJS.ErrnoException;
			if (error.code === "ENOENT") {
				return { executed: false, value: undefined };
			}
			return { executed: true, value: undefined };
		}

		if (result.status !== 0) {
			return { executed: true, value: undefined };
		}

		const value = (result.stdout ?? "").trim();
		return { executed: true, value: value || undefined };
	} catch {
		return { executed: false, value: undefined };
	}
}

function executeWithDefaultShell(command: string): string | undefined {
	try {
		const output = execSync(command, {
			encoding: "utf-8",
			timeout: 10000,
			stdio: ["ignore", "pipe", "ignore"],
		});
		return output.trim() || undefined;
	} catch {
		return undefined;
	}
}

function executeCommandUncached(command: string): string | undefined {
	return process.platform === "win32"
		? (() => {
				const configuredResult = executeWithConfiguredShell(command);
				return configuredResult.executed ? configuredResult.value : executeWithDefaultShell(command);
			})()
		: executeWithDefaultShell(command);
}

function resolveConfigValue(config: string, env?: Record<string, string>): string | { command: string } | { missing: string[] } {
	const reference = parseConfigValueReference(config);
	if (reference.type === "command") {
		return executeCommandUncached(reference.command) ?? { command: reference.command };
	}

	let resolved = "";
	const missing = new Set<string>();
	for (const part of reference.parts) {
		if (part.type === "literal") {
			resolved += part.value;
			continue;
		}
		const value = env?.[part.name] || process.env[part.name];
		if (value) resolved += value;
		else missing.add(part.name);
	}
	return missing.size ? { missing: [...missing] } : resolved;
}

export function resolveConfigValueUncached(config: string, env?: Record<string, string>): string | undefined {
	const result = resolveConfigValue(config, env);
	return typeof result === "string" ? result : undefined;
}

export function resolveConfigValueOrThrow(config: string, description: string, env?: Record<string, string>): string {
	const result = resolveConfigValue(config, env);
	if (typeof result === "string") return result;
	if ("command" in result) {
		throw new Error(`Failed to resolve ${description} from shell command: ${result.command}`);
	}
	const { missing } = result;
	throw new Error(`Failed to resolve ${description} from environment variable${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}`);
}

export function resolveHeadersOrThrow(
	headers: Record<string, string> | undefined,
	description: string,
	env?: Record<string, string>,
): Record<string, string> | undefined {
	if (!headers) return undefined;
	const resolved: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers)) {
		resolved[key] = resolveConfigValueOrThrow(value, `${description} header "${key}"`, env);
	}
	return Object.keys(resolved).length > 0 ? resolved : undefined;
}
