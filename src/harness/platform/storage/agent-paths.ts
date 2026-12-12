import { homedir } from "node:os";
import { basename, isAbsolute, join, posix, resolve as nodeResolvePath, win32 } from "node:path";
import { fileURLToPath } from "node:url";

export function getPathComparisonKey(path: string): string {
	const pathApi = getPlatformPathApi();
	const resolvedPath = pathApi.resolve(path);
	return pathApi === win32 ? resolvedPath.toLowerCase() : resolvedPath;
}

function getPlatformPathApi(): typeof win32 {
	return process.platform === "win32" ? win32 : posix;
}

export function pathsEqual(left: string, right: string): boolean {
	return getPathComparisonKey(left) === getPathComparisonKey(right);
}

export function normalizeWindowsShellPath(filePath: string): string {
	if (!filePath.startsWith("/") || filePath.startsWith("//") || filePath.includes("\\")) return filePath;
	const match = filePath.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
	if (!match?.[1]) return filePath;
	const suffix = match[2]?.replaceAll("/", "\\");
	return `${match[1].toUpperCase()}:\\${suffix ?? ""}`;
}

export function normalizePath(input: string): string {
	let normalized = input;
	if (process.platform === "win32") {
		normalized = normalizeWindowsShellPath(normalized);
	}

	if (normalized === "~") return homedir();
	if (normalized.startsWith("~/") || (process.platform === "win32" && normalized.startsWith("~\\")))
		return join(homedir(), normalized.slice(2));

	if (/^file:\/\//.test(normalized)) {
		return fileURLToPath(normalized);
	}

	return normalized;
}

export function resolvePath(input: string, baseDir: string = process.cwd()): string {
	const normalized = normalizePath(input);
	const normalizedBaseDir = normalizePath(baseDir);
	return isAbsolute(normalized) ? nodeResolvePath(normalized) : nodeResolvePath(normalizedBaseDir, normalized);
}

export const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
export function getAgentDir(): string {
	const override = process.env[ENV_AGENT_DIR];
	return override ? normalizePath(override) : join(homedir(), ".pi", "agent");
}
export const getSessionsDir = () => join(getAgentDir(), "sessions");
export const getDebugLogPath = () => join(getAgentDir(), "pi-debug.log");
export function getDefaultSessionDirPath(cwd: string, agentDir: string = getAgentDir()): string {
	const resolvedCwd = resolvePath(cwd);
	const resolvedAgentDir = resolvePath(agentDir);
	const safePath = `--${resolvedCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
	return join(resolvedAgentDir, "sessions", safePath);
}
export const localSessionStorageKey = (cwd: string) => basename(getDefaultSessionDirPath(cwd));
