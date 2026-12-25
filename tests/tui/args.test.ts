import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { remoteLocation } from "../../src/harness/workspace/remote/connections/target.ts";
import { parseTuiArgs } from "../../src/tui/args.ts";

it("默认打开当前目录，--cwd 仍接受本机路径和远程地址", () => {
	expect(parseTuiArgs([]).cwd).toBe(process.cwd());
	expect(parseTuiArgs(["--cwd", "./app"]).cwd).toBe("./app");
	expect(parseTuiArgs(["--cwd", "ssh://devbox:repo/app"]).cwd).toBe("ssh://devbox:repo/app");
});

it("通过 --ssh 打开远端默认目录或指定路径", () => {
	expect(parseTuiArgs(["--ssh", "devbox"]).cwd).toBe("ssh://devbox");
	const { cwd } = parseTuiArgs(["--ssh", "winbox:C:/My Projects/app"]);
	expect(remoteLocation(cwd)).toEqual({ protocol: "ssh", authority: "winbox", path: "C:/My Projects/app" });
});

it("通过 --container 打开容器默认目录或指定路径", () => {
	expect(parseTuiArgs(["--container", "docker@dev"]).cwd).toBe("container://docker@dev");
	const { cwd } = parseTuiArgs(["--container", "nerdctl@dev:/srv/项目 A"]);
	expect(remoteLocation(cwd)).toEqual({ protocol: "container", authority: "nerdctl@dev", path: "/srv/项目 A" });
});

function runCli(...args: string[]) {
	return spawnSync("bun", ["src/tui/main.ts", ...args], {
		encoding: "utf8", timeout: 10_000, env: { ...process.env, PI_SUBAGENT_CHILD: undefined },
	});
}

it("只在 Windows 上提供 --wsl 选项", () => {
	const help = runCli("--help");
	expect(help.status).toBe(0);
	expect(help.stdout.includes("--wsl")).toBe(process.platform === "win32");
	if (process.platform === "win32") {
		const { cwd } = parseTuiArgs(["--wsl", "Ubuntu-24.04:~/项目 A"]);
		expect(remoteLocation(cwd)).toEqual({ protocol: "wsl", authority: "Ubuntu-24.04", path: "~/项目 A" });
	} else {
		const result = runCli("--wsl", "Ubuntu");
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("unknown option '--wsl'");
	}
});

const conflicts = [["--ssh", "--cwd"], ["--container", "--ssh"], ["--container", "--cwd"]];
if (process.platform === "win32") conflicts.push(["--ssh", "--wsl"], ["--wsl", "--cwd"], ["--container", "--wsl"]);
it.each(conflicts)("拒绝同时指定 %s 和 %s", (first, second) => {
	const result = runCli(first, "devbox", second, "Ubuntu");
	expect(result.status).toBe(1);
	expect(result.stderr).toContain(first);
	expect(result.stderr).toContain(second);
});
