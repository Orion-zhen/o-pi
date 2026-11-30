import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SshWorkspace } from "./workspace.ts";
import { isSshSessionCwd } from "./session-cwd.ts";
import { validTemplateName } from "../prompt-resources/discovery.ts";

/** SDK 从文件名注册模板。保留别名和原始 Markdown，解析及参数展开交给 SDK。 */
export class SshPromptTemplates {
	private dir?: string;

	constructor(private readonly workspace: Pick<SshWorkspace, "promptTemplates" | "paths">, private readonly localState: string) {}

	async discover(cwd: string): Promise<string[]> {
		if (!isSshSessionCwd(cwd, this.localState)) return [];
		await this.dispose();
		const paths: string[] = [];
		try {
			await this.workspace.promptTemplates(({ path: file, content }) => {
				const name = this.workspace.paths.basename(file);
				if (!validTemplateName(name, process.platform === "win32")) throw new Error("Invalid SSH template name");
				this.dir ??= mkdtempSync(path.join(tmpdir(), "opi-prompts-"));
				const local = path.join(this.dir, name);
				writeFileSync(local, content, { mode: 0o600, flag: "wx" });
				paths.push(local);
			});
			return paths;
		} catch (error) { await this.dispose(); throw error; }
	}

	async dispose() {
		if (this.dir) await rm(this.dir, { recursive: true, force: true });
		delete this.dir;
	}
}
