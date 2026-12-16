import { spawnSync } from "node:child_process";
import path, { basename, delimiter, relative, resolve, win32 } from "node:path";
import which from "which";
import { isFullyQualifiedPath } from "../storage/paths.ts";

export interface ShellConfig {
	executable: string;
	args: string[];
	transport: "argv" | "stdin" | "env";
}

const windows = process.platform === "win32";
export const SHELL_COMMAND_ENV_VAR = "PI_BASH_COMMAND";
const WINDOWS_ENV_COMMAND_RUNNER = `: "\${${SHELL_COMMAND_ENV_VAR}?pi: the command was not passed in ${SHELL_COMMAND_ENV_VAR}}"; eval -- "unset ${SHELL_COMMAND_ENV_VAR}; $${SHELL_COMMAND_ENV_VAR}"`;

function bashConfig(executable: string): ShellConfig {
	if (!windows) return { executable, args: ["-c"], transport: "argv" };
	const file = win32.normalize(executable).toLowerCase();
	const root = process.env.SystemRoot;
	if (root && ["System32", "Sysnative"].some(dir => file === win32.join(root, dir, "bash.exe").toLowerCase())) {
		return { executable, args: ["-s"], transport: "stdin" };
	}
	if (file.split("\\").includes("windowsapps")) return { executable, args: ["-c"], transport: "argv" };
	return { executable, args: ["-c", WINDOWS_ENV_COMMAND_RUNNER], transport: "env" };
}

function executableAt(file: string) {
	const match = which.sync(file, { nothrow: true, pathExt: ".EXE" });
	return match && !relative(file, match) ? file : undefined;
}

function findExecutableOnPath(name: string) {
	// Windows 的 which 会先搜索当前目录，这里只查 PATH。
	for (const entry of process.env.PATH?.split(delimiter) ?? []) {
		const directory = windows && /^".*"$/.test(entry) ? entry.slice(1, -1) : entry;
		if (!directory) continue;
		const file = which.sync(resolve(directory, name), { nothrow: true, pathExt: ".EXE" });
		if (file) return file;
	}
}

function findGitBash() {
	const git = findExecutableOnPath("git.exe");
	if (!git) return;
	const result = spawnSync(git, ["var", "GIT_SHELL_PATH"], { encoding: "utf-8", timeout: 5000, windowsHide: true });
	if (result.status !== 0) return;
	const shell = win32.normalize(result.stdout.trim());
	const suffix = "usr\\bin\\sh.exe";
	if (!shell.toLowerCase().endsWith(`\\${suffix}`)) return;
	return executableAt(win32.join(shell.slice(0, -suffix.length), "bin", "bash.exe"));
}

function detectBash() {
	if (!windows) return executableAt("/bin/bash") ?? findExecutableOnPath("bash");
	for (const root of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]) {
		if (!root) continue;
		const file = executableAt(win32.join(root, "Git", "bin", "bash.exe"));
		if (file) return file;
	}
	return findGitBash() ?? findExecutableOnPath("bash.exe");
}

export function findBash(bashPath: string | null): ShellConfig | { error: string } {
	if (bashPath === null) {
		const file = detectBash();
		return file ? bashConfig(file) : { error: "Bash not found. Install Bash or set bash_path in configs/shell-tools.jsonc." };
	}
	const absolute = isFullyQualifiedPath(bashPath, path);
	if (!absolute && basename(bashPath) !== bashPath) return { error: `bash_path must be an absolute path or a name in PATH: ${bashPath}` };
	const file = absolute ? executableAt(bashPath) : findExecutableOnPath(bashPath);
	if (!file) return { error: `Bash executable not found (bash_path): ${bashPath}` };
	if (/^sh(?:\.exe)?$/iu.test(basename(file))) return { error: `bash_path requires Bash, not sh: ${file}` };
	return bashConfig(file);
}

export function getBashConfig(bashPath: string | null = null): ShellConfig {
	const result = findBash(bashPath);
	if ("error" in result) throw new Error(result.error);
	return result;
}

export function getLoginBashConfig(): ShellConfig {
	const file = findExecutableOnPath("bash");
	if (!file) throw new Error("Remote workspace requires Bash in PATH");
	return bashConfig(file);
}

export function findPowerShell() {
	return findExecutableOnPath("pwsh") ?? findExecutableOnPath("powershell");
}

export function getPowerShellConfig(): ShellConfig {
	const executable = findPowerShell();
	if (!executable) throw new Error("No pwsh or powershell executable found in PATH.");
	return { executable, args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"], transport: "argv" };
}
