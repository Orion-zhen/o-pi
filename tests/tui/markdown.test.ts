import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import { expect, it, onTestFinished, vi } from "vitest";
import { SessionManager } from "../../src/harness/session/history/manager.ts";
import { prepareRemoteSessionDir } from "../../src/harness/workspace/remote/session-state/directory.ts";
import * as ssh from "../../src/harness/workspace/remote/workspace.ts";
import { assistant, text, user } from "../helpers/transcript-fixtures.ts";
import { agentDir, cwd, rawScreen, reply, screen, shown, start, terminal } from "./helpers.ts";

function hyperlinks(enabled: boolean) {
	const original = getCapabilities();
	onTestFinished(() => setCapabilities(original));
	setCapabilities({ ...original, hyperlinks: enabled });
}

function targets() {
	return Array.from(rawScreen().join("\n").matchAll(/\x1b\]8;;([^\x1b\x07]+)\x1b\\/g), match => match[1]);
}

it.each([true, false])("按终端超链接能力显示 Markdown 文件路径、行号和网址：%s", async enabled => {
	hyperlinks(enabled);
	const file = join(cwd, "笔记 1.md");
	await writeFile(file, "");
	reply.mockReturnValueOnce({ text: [
		`[相对](<笔记 1.md:12:3>) [绝对](<${file}#L3-L5>) [缺失](missing.md:5)`,
		"[网站](https://pi.dev/)",
	].join("\n\n") });
	await start();
	terminal.type("查看链接\r");
	await shown("网站");
	const url = pathToFileURL(file).href;
	expect(targets()).toEqual(enabled ? [url, url, "https://pi.dev/"] : []);
	expect(screen().join("\n")).toContain(enabled ? "相对 绝对 缺失 (missing.md:5)" : "相对 (笔记 1.md:12:3)");
});

it("SSH 会话中的文件链接不指向本机同名文件", async () => {
	hyperlinks(true);
	const file = join(cwd, "notes.md");
	await writeFile(file, "");
	const dir = await prepareRemoteSessionDir(agentDir, { protocol: "ssh", authority: "dev", path: "/repo" });
	const history = SessionManager.create(dir, dir);
	history.appendMessage(user);
	history.appendMessage(assistant([text(`[绝对](<${file}>) [相对](notes.md) [网站](https://pi.dev/)`)], "stop"));
	using _connect = vi.spyOn(ssh, "openRemoteWorkspace").mockRejectedValue(new Error("主机不可达"));
	await start();
	terminal.type(`/import ${history.getSessionFile()}\r`);
	await shown("离线只读");
	await shown("网站");
	expect(targets()).toEqual(["https://pi.dev/"]);
});
