import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NativeFileSystem } from "../filesystem/contracts/native.ts";
import { isNativeError } from "../filesystem/kernel/native-error.ts";
import { readProjectResourceText } from "./project-text.ts";

/** SDK 只接受宿主模板路径。只暂存受信任项目中实际发现的 Markdown。 */
export class SshPromptTemplates {
	private dir?: string;

	async discover(root: string, fs: NativeFileSystem): Promise<string[]> {
		await this.dispose();
		const templates = new Map<string, string>();
		for (let ancestor = root; ; ancestor = path.posix.dirname(ancestor)) {
			const dirs = [path.posix.join(ancestor, ".agents/prompts")];
			if (ancestor === root) dirs.unshift(path.posix.join(root, ".pi/prompts"));
			for (const dir of dirs) {
				if (await fs.realpath(dir).catch(missing) !== dir) continue;
				for (const entry of await fs.readdir(dir).catch(missing) ?? []) {
					const { name } = entry;
					if (!name.endsWith(".md") || entry.kind !== "file" && entry.kind !== "symlink" || templates.has(name)) continue;
					if (process.platform === "win32" && (/[<>:"\\|?*\x00-\x1f]/u.test(name) || /^(?:aux|con|prn|nul|com[1-9]|lpt[1-9])\./iu.test(name))) continue;
					const file = await fs.realpath(path.posix.join(dir, name)).catch(missing);
					if (file?.startsWith(dir + "/")) templates.set(name, file);
				}
			}
			if (path.posix.dirname(ancestor) === ancestor || await fs.lstat(path.posix.join(ancestor, ".git")).catch(missing)) break;
		}
		const paths: string[] = [];
		try {
			for (const [name, file] of templates) {
				this.dir ??= await mkdtemp(path.join(tmpdir(), "opi-prompts-"));
				const local = path.join(this.dir, name);
				await writeFile(local, await readProjectResourceText(fs, file), { mode: 0o600, flag: "wx" });
				paths.push(local);
			}
			return paths;
		} catch (error) { await this.dispose(); throw error; }
	}

	async dispose() {
		if (this.dir) await rm(this.dir, { recursive: true, force: true });
		delete this.dir;
	}
}

function missing(error: unknown): undefined {
	if (!isNativeError(error, "not-found")) throw error;
}
