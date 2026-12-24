import { execSync, spawnSync } from "node:child_process";
import { findBash, SHELL_COMMAND_ENV_VAR } from "../platform/process/shell-config.ts";

/** $$ 和 $! 转义单字符，无效的 ${...} 整段保留，不展开其中的变量。 */
function expandTemplate(config: string, lookup: (name: string) => string): string {
	return config.replace(/\$(\$|!|\{[^}]*\}|[A-Za-z_]\w*)/gu, (source: string, token: string) => {
		if (token === "$" || token === "!") return token;
		if (!token.startsWith("{")) return lookup(token);
		const name = token.slice(1, -1);
		return /^[A-Za-z_]\w*$/u.test(name) ? lookup(name) : source;
	});
}

export function getConfigValueEnvVarNames(config: string): string[] {
	if (config.startsWith("!")) return [];
	const names = new Set<string>();
	expandTemplate(config, name => {
		names.add(name);
		return "";
	});
	return [...names];
}

function executeCommandUncached(command: string): string | undefined {
	if (process.platform !== "win32") return executeWithDefaultShell(command);
	const bash = findBash(null);
	if ("error" in bash) return executeWithDefaultShell(command);
	const { executable, args, transport } = bash;
	const stdin = transport === "stdin";
	const result = spawnSync(executable, transport === "argv" ? [...args, command] : args, {
		encoding: "utf-8",
		env: transport === "env" ? { ...process.env, [SHELL_COMMAND_ENV_VAR]: command } : undefined,
		input: stdin ? command : undefined,
		timeout: 10000,
		stdio: [stdin ? "pipe" : "ignore", "pipe", "ignore"],
		windowsHide: true,
	});
	// 探测后解释器可能已被移除。命令一旦启动就不重跑。
	if (result.error && "code" in result.error && result.error.code === "ENOENT") return executeWithDefaultShell(command);
	if (result.error || result.status !== 0) return undefined;
	return result.stdout.trim() || undefined;
}

export function executeWithDefaultShell(command: string): string | undefined {
	try {
		const output = execSync(command, {
			encoding: "utf-8",
			timeout: 10000,
			stdio: ["ignore", "pipe", "ignore"],
			windowsHide: true,
		});
		return output.trim() || undefined;
	} catch {
		return undefined;
	}
}

function resolveConfigValue(config: string, env?: Record<string, string>): string | { command: string } | { missing: string[] } {
	if (config.startsWith("!")) {
		const command = config.slice(1);
		return executeCommandUncached(command) ?? { command };
	}

	const missing = new Set<string>();
	const resolved = expandTemplate(config, name => {
		const value = env?.[name] || process.env[name];
		if (!value) missing.add(name);
		return value ?? "";
	});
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
