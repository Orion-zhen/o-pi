import { execFile } from "node:child_process";
import { lstatSync, readFileSync, type Stats } from "node:fs";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { replaceConfigFile } from "../../../harness/workspace/config/file.ts";
import { isNotFound } from "../../../harness/workspace/config/loader.ts";
import { sshProgram } from "../../../harness/workspace/remote/connections/ssh/launch.ts";

const run = promisify(execFile);
const configPath = () => path.join(userInfo().homedir, ".ssh", "config");
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function requireRegularFile(info: Stats) {
	if (!info.isFile()) throw new Error("~/.ssh/config 不是普通文件。");
}

export async function readSshConfig(): Promise<string | null> {
	const file = configPath();
	try {
		requireRegularFile(await lstat(file));
		return decoder.decode(await readFile(file));
	} catch (error) {
		if (isNotFound(error)) return null;
		throw error;
	}
}

export async function saveSshConfig(original: string | null, content: string): Promise<void> {
	const file = configPath();
	const program = sshProgram();
	const directory = await mkdtemp(path.join(tmpdir(), "opi-ssh-config-"));
	const candidate = path.join(directory, "config");
	try {
		await writeFile(candidate, content, { mode: 0o600 });
		try {
			await run(program, ["-G", "-T", "-F", candidate, "--", "localhost"], { windowsHide: true });
		} catch (error) {
			const diagnostic = error instanceof Error && "stderr" in error && typeof error.stderr === "string" ? error.stderr.trim() : "";
			if (diagnostic) throw new Error(diagnostic.replaceAll(candidate, "~/.ssh/config"), { cause: error });
			throw error;
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
	await replaceConfigFile(file, original, content, { readCurrent(target) {
		requireRegularFile(lstatSync(target));
		return decoder.decode(readFileSync(target));
	} });
}
