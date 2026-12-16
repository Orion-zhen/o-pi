import { describe, expect, it } from "vitest";
import { localApprovalPaths } from "../../../helpers/approval-paths.ts";
import { buildBashApprovalRequest } from "../../../../src/harness/tools/approval/request/bash/parse.ts";

async function sudoCommand(command: string, env: NodeJS.ProcessEnv = {}) {
	return (await buildBashApprovalRequest(command, { command, cwd: "/", env }, { runtime: localApprovalPaths, askpass: true })).askpassCommand;
}

describe.skipIf(process.platform === "win32")("sudo askpass", () => {
	it("续行仍属于同一参数，替换 sudo 前缀不改写参数原文", async () => {
		const args = "printf %s first\\\nsecond";
		expect(await sudoCommand(`sudo ${args}`)).toBe(`exec /usr/bin/sudo -A -- ${args}`);
	});

	it("只替换实际执行脚本的 sudo，不接管启动钩子或内嵌 sudo", async () => {
		const command = "sudo cat skill://demo/notes.txt";
		const script = "sudo cat '/skills/demo with space/notes.txt'";
		const request = await buildBashApprovalRequest(command, { command: script, cwd: "/", env: {} }, { runtime: localApprovalPaths, askpass: true });
		expect(request.detail.command).toBe(command);
		expect(request.askpassCommand).toBe("exec /usr/bin/sudo -A -- cat '/skills/demo with space/notes.txt'");
		expect(await sudoCommand("sudo id", { BASH_ENV: "init.sh" })).toBeUndefined();
		expect(await sudoCommand("bash -c 'sudo id'")).toBeUndefined();
	});

	it.each(["sudo -n id", "sudo cat \"$HOME/report\"", "sudo id | cat", "sudo id >report"])("原样执行 %s", async (command) => {
		expect(await sudoCommand(command)).toBeUndefined();
	});
});
