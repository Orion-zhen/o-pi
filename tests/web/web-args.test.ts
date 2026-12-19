import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseWebArgs } from "../../src/web/args.ts";

function runCli(...args: string[]) {
	return spawnSync("bun", ["src/web/main.ts", ...args], {
		encoding: "utf8", timeout: 10_000, env: { ...process.env, PI_SUBAGENT_CHILD: undefined },
	});
}

describe("opi-web 命令行", () => {
	it("默认在当前目录监听 0.0.0.0:19198", () => {
		expect(parseWebArgs([])).toEqual({ cwd: process.cwd(), host: "0.0.0.0", port: 19198 });
	});

	it("解析显式配置和 TLS 文件", () => {
		expect(parseWebArgs([
			"--host", "127.0.0.1", "--port=443", "--agent-dir", "/tmp/agent dir", "--cwd", "/tmp/project with spaces",
			"--cert", "cert.pem", "--key", "key.pem",
		])).toEqual({ host: "127.0.0.1", port: 443, agentDir: "/tmp/agent dir", cwd: "/tmp/project with spaces", cert: "cert.pem", key: "key.pem" });
	});

	it.each(["0", "65535"])("接受边界端口 %s 和 -p", port => {
		expect(parseWebArgs(["-p", port]).port).toBe(Number(port));
	});

	it("--help 显示监听默认值、TLS 选项和公网风险，不启动服务", () => {
		const result = runCli("--help");
		expect(result.status).toBe(0);
		expect(result.stderr).toBe("");
		for (const text of ["Usage: opi-web", "--host", "--port", "--cwd", "--cert", "--key", "19198", "0.0.0.0", "请勿暴露到公网"]) {
			expect(result.stdout).toContain(text);
		}
		expect(result.stdout).not.toContain("opi-web: http");
	});

	it.each([
		["--port", ""], ["--port", " "], ["--port", "-1"], ["--port", "65536"],
		["--port", "1.5"], ["--port", "1e3"], ["--port", "0x50"], ["--port", "abc"],
		["--unknown"], ["--port"], ["--agent-dir="], ["project"], ["--cert", "cert.pem"],
		["--key", "key.pem"], ["--cert=", "--key=key.pem"],
	].map(args => ({ args })))("拒绝无效参数 $args", ({ args }) => {
		const result = runCli(...args);
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("opi-web --help");
		expect(result.stderr).not.toContain("\n    at ");
	});
});
