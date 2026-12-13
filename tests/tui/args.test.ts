import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { remoteLocation } from "../../src/harness/workspace/remote/connections/target.ts";
import { parseTuiArgs } from "../../src/tui/args.ts";

it.each([
	["ssh", "devbox", ""], ["ssh", "devbox", "/srv/app"], ["ssh", "winbox", "C:/My Projects/app"],
	["wsl", "Ubuntu", ""], ["wsl", "Ubuntu-24.04", "~/项目 A"],
])("--%s 连接 %s，保留远端路径 %j", (protocol, authority, path) => {
	const target = path ? `${authority}:${path}` : authority;
	const { cwd } = parseTuiArgs([`--${protocol}`, target], protocol === "wsl" ? "win32" : process.platform);
	expect(remoteLocation(cwd)).toEqual({ protocol, authority, path });
});

it("默认打开当前目录，--cwd 仍接受本机路径和远程地址", () => {
	expect(parseTuiArgs([]).cwd).toBe(process.cwd());
	for (const cwd of ["./app", "ssh://devbox:repo/app", "wsl://Ubuntu/srv/app"]) {
		expect(parseTuiArgs(["--cwd", cwd]).cwd).toBe(cwd);
	}
});

function runCli(...args: string[]) {
	return spawnSync("bun", ["src/tui/main.ts", ...args], { encoding: "utf8" });
}

it("只在 Windows 上提供 --wsl 选项", () => {
	const help = runCli("--help");
	expect(help.status).toBe(0);
	expect(help.stdout.includes("--wsl")).toBe(process.platform === "win32");
	if (process.platform !== "win32") {
		const result = runCli("--wsl", "Ubuntu");
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("unknown option '--wsl'");
	}
});

const conflicts = [["--ssh", "--cwd"]];
if (process.platform === "win32") conflicts.push(["--ssh", "--wsl"], ["--wsl", "--cwd"]);
it.each(conflicts)("拒绝同时指定 %s 和 %s", (first, second) => {
	const result = runCli(first, "devbox", second, "Ubuntu");
	expect(result.status).toBe(1);
	expect(result.stderr).toContain(first);
	expect(result.stderr).toContain(second);
});
