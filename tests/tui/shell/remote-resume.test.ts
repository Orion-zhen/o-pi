import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { formatResumeCommand } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/interactive-mode.js";
import { bindRemoteResumeHint } from "../../../src/tui/shell/remote-resume.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-remote-resume-");

it("空会话不安装钩子，持久化后只替换 SDK 退出命令并恢复 stdout", () => {
	const manager = SessionManager.create(temp.path, temp.path);
	const target = ["--ssh", "devbox:/srv/my project"];
	const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
	Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
	const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
	try {
		expect(bindRemoteResumeHint(manager, target, [])).toBeUndefined();
		expect(process.stdout.write).toBe(write);
		manager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
		const sdkCommand = formatResumeCommand(manager);
		bindRemoteResumeHint(manager, target, ["--no-extensions"]);
		process.stdout.write("other output\n");
		process.stdout.write(`Resume:\n${sdkCommand}\n`);
		expect(write.mock.calls[0]).toEqual(["other output\n"]);
		const hint = write.mock.lastCall?.[0];
		expect(hint).toContain("Resume:\nopi --ssh 'devbox:/srv/my project'");
		expect(hint).toContain(`--session ${manager.getSessionId()} --no-extensions\n`);
		expect(process.stdout.write).toBe(write);
	} finally {
		write.mockRestore();
		if (tty) Object.defineProperty(process.stdout, "isTTY", tty);
		else Reflect.deleteProperty(process.stdout, "isTTY");
	}
});
