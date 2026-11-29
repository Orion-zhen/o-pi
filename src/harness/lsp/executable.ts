import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";
import which from "which";

export async function findLspExecutable(command: string, cwd: string): Promise<string | null> {
	const windows = process.platform === "win32";
	const explicit = command.includes("/") || command.includes(path.sep);
	// 相对 PATH 和显式命令都从工作区解析，不改变共享进程的 cwd。
	const directories = explicit ? [""] : [
		...(windows ? [cwd] : []),
		...(process.env.PATH ?? (windows ? "" : "/usr/bin:/bin")).split(path.delimiter),
	];
	for (const entry of directories) {
		const directory = windows && /^".*"$/.test(entry) ? entry.slice(1, -1) : entry;
		const file = path.resolve(cwd, directory, command);
		if (windows) {
			const executable = await which(file, { nothrow: true });
			if (executable !== null) return executable;
		} else {
			try {
				await access(file, constants.X_OK);
				if ((await stat(file)).isFile()) return file;
			} catch (error) {
				if (!(error instanceof Error && "code" in error && ["ENOENT", "EACCES", "ENOTDIR"].includes(String(error.code)))) throw error;
			}
		}
	}
	return null;
}
