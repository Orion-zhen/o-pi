import { constants } from "node:fs";
import { access as fsAccess } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join, delimiter, win32 } from "node:path";
import { getAgentDir } from "../../../platform/storage/agent-paths.ts";
import { waitForChildProcess } from "./wait-process.ts";
import { getShellConfig, getPowerShellConfig, SHELL_COMMAND_ENV_VAR, type ShellConfig } from "../../../platform/process/shell-config.ts";

function getShellEnv(): NodeJS.ProcessEnv {
	const binDir = join(getAgentDir(), "bin");
	const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
	const currentPath = process.env[pathKey] ?? "";
	const pathEntries = currentPath.split(delimiter).filter(Boolean);
	const hasBinDir = pathEntries.includes(binDir);
	const updatedPath = hasBinDir ? currentPath : [binDir, currentPath].filter(Boolean).join(delimiter);

	return {
		...process.env,
		[pathKey]: updatedPath,
	};
}

export interface BashOperations {
	exec: (
		command: string,
		cwd: string,
		options: {
			onData: (data: Buffer) => void;
			signal?: AbortSignal;
			timeout?: number;
			env?: NodeJS.ProcessEnv;
		},
	) => Promise<{ exitCode: number }>;
}

const UTF8_OUTPUT_PREFIX = "try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n";
const WINDOWS_POWERSHELL_EXIT_SUFFIX =
	'\n;\nif ($?) { exit 0 }\nif (($LASTEXITCODE -eq 0) -and ("$($Error[0].FullyQualifiedErrorId)" -like "NativeCommandError*")) { exit 0 }\nexit 1';

function createLocalShellOperations(shellName: "bash" | "PowerShell", resolveShellConfig: () => ShellConfig): BashOperations {
	return {
		exec: async (command, cwd, { onData, signal, timeout, env }) => {
			signal?.throwIfAborted();
			const shellConfig = resolveShellConfig();
			try {
				await fsAccess(cwd, constants.F_OK);
			} catch {
				throw new Error(`Working directory does not exist: ${cwd}\nCannot execute ${shellName} commands.`);
			}

			signal?.throwIfAborted();
			if (shellName === "PowerShell") {
				const legacy = win32.basename(shellConfig.shell).toLowerCase() === "powershell.exe";
				command = UTF8_OUTPUT_PREFIX + command + (legacy ? WINDOWS_POWERSHELL_EXIT_SUFFIX : "");
			}
			const transport = shellConfig.commandTransport ?? "argv";
			const commandFromStdin = transport === "stdin";
			const shellEnv = env ?? getShellEnv();
			const child = spawn(
				shellConfig.shell,
				transport === "argv" ? [...shellConfig.args, command] : shellConfig.args,
				{
					cwd,
					detached: process.platform !== "win32",
					env: transport === "env" ? { ...shellEnv, [SHELL_COMMAND_ENV_VAR]: command } : shellEnv,
					stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "pipe"],
					windowsHide: true,
				},
			);
			if (commandFromStdin) {
				child.stdin?.on("error", () => {});
				child.stdin?.end(command);
			}
			return waitForChildProcess(child, onData, signal, timeout);
		},
	};
}

export function createLocalBashOperations(shellPath?: string): BashOperations {
	return createLocalShellOperations("bash", () => getShellConfig(shellPath));
}

export function createLocalPowerShellOperations(): BashOperations {
	return createLocalShellOperations("PowerShell", getPowerShellConfig);
}
