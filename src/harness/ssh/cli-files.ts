import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { resolveNativeInputPath } from "../filesystem/kernel/access-policy.ts";
import { readBoundedFile } from "../filesystem/kernel/read-bounded-file.ts";
import { escapeXml } from "../system-prompt/render.ts";
import type { SshWorkspace } from "./workspace.ts";

/** SDK 从宿主文件生成首条消息和图片。只暂存用户点名的附件，模型看到的仍是远端文件名。 */
export async function stageCliFiles(args: string[], workspace: SshWorkspace) {
	const indices = new Set(parseArgs(args.map((arg, i) => arg.startsWith("@") ? `@${i}` : arg)).fileArgs.map(Number));
	const dir = await mkdtemp(path.join(tmpdir(), "opi-attachments-"));
	const names = new Map<string, string>();
	const onExit = () => rmSync(dir, { recursive: true, force: true });
	process.once("exit", onExit);
	let disposed = false;
	async function dispose() {
		if (disposed) return;
		await rm(dir, { recursive: true, force: true });
		disposed = true;
		process.off("exit", onExit);
	}
	try {
		for (const [i, arg] of args.entries()) {
			if (!indices.has(i)) continue;
			const remote = resolveNativeInputPath(workspace.root, arg.slice(1), workspace.homeDirectory, workspace.paths);
			const file = await workspace.native.realpath(remote);
			const bytes = await readBoundedFile(workspace.native, file, {
				maxBytes: 32 * 1024 * 1024,
				tooLarge: `Attachment exceeds 32 MiB: ${remote}`,
				incomplete: `Incomplete attachment: ${remote}`,
			});
			const local = path.join(dir, String(i));
			await writeFile(local, bytes, { mode: 0o600 });
			names.set(`<file name="${local}">`, `<file name="${escapeXml(remote)}">`);
			args[i] = `@${local}`;
		}
		const extension: InlineExtension = { name: "ssh-cli-files", factory(pi) {
			pi.on("input", async event => {
				let text = event.text;
				for (const [from, to] of names) text = text.replace(from, () => to);
				if (text === event.text) return;
				names.clear();
				await dispose();
				return { action: "transform", text };
			});
		} };
		return { extension, dispose };
	} catch (error) { await dispose(); throw error; }
}
