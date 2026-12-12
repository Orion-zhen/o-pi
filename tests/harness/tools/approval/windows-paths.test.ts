import path from "node:path";
import { expect, it, vi } from "vitest";
import { evaluateShellGatePolicy } from "../../../../src/harness/tools/approval/rules/policy.ts";
import { SessionApprovalStore } from "../../../../src/harness/tools/approval/rules/store.ts";
import type { ShellPolicyConfig } from "../../../../src/harness/tools/approval/types.ts";
import { buildFileApprovalRequest } from "../../../../src/harness/tools/approval/request/tools.ts";
import { matchesExactPath, resolvePathGlobs } from "../../../../src/harness/tools/approval/rules/path-match.ts";
import { workspaceApprovalPaths } from "../../../../src/harness/tools/approval/request/path.ts";
import { buildBashApprovalRequest } from "../../../../src/harness/tools/approval/request/bash/parse.ts";

vi.mock("node:path", async (load) => ({ default: (await load<typeof import("node:path")>()).win32 }));

const windows = { bash: true, paths: path.win32, homeDirectory: "C:/Users/Dev", temporaryDirectory: "D:/Temp" };
const runtime = workspaceApprovalPaths(windows);
const pathGlobs = (...patterns: string[]) => resolvePathGlobs(patterns, "path", { ...windows, bindings: [] });

function bashRequest(command: string, cwd: string) {
	return buildBashApprovalRequest(command, { command, cwd, env: {} }, { runtime });
}

it.each([
	["d:/TEMP/log", "d:/TEMP/log", true],
	["D:/Temp", "D:/Temp", false],
	["D:/Temp/../log", "D:/log", false],
	["C:/Temp/log", "C:/Temp/log", false],
	["//server/share/log", "//server/share/log", false],
	["result.log", "D:/work/result.log", false],
] as const)("按 Windows 宿主路径解析重定向: %s", async (input, expected, temporary) => {
	const request = await bashRequest(`echo ok >"${input}"`, "D:\\work");
	const redirect = request.units.find((unit) => unit.action === "write_redirect");
	expect(redirect?.target).toEqual({ kind: "path", value: expected });
	expect(redirect?.effect_scope).toBe(temporary ? "temporary" : undefined);
});

it("Windows 上审批远端写入和重定向时只使用 Linux 路径与 HOME", async () => {
	const home = "/home/Dev", cwd = `${home}/repo`;
	const remote = workspaceApprovalPaths({ bash: true, paths: path.posix, homeDirectory: home, temporaryDirectory: "/tmp" });
	const file = buildFileApprovalRequest({ toolName: "write", type: "tool_call", toolCallId: "w", input: { path: "~/repo/OUT", content: "" } }, cwd, remote);
	const command = 'echo ok >OUT';
	const shell = await buildBashApprovalRequest(command, { command, cwd, env: {} }, { runtime: remote });
	const redirect = shell.units.find(u => u.action === "write_redirect");
	expect(shell.cwd).toBe(cwd);
	expect(file.unit.target).toEqual({ kind: "path", value: `${cwd}/OUT` });
	expect(redirect?.target).toEqual(file.unit.target);
	const variables = { paths: path.posix, homeDirectory: home, bindings: [] };
	const globs = resolvePathGlobs(["$HOME/repo/**", "%SystemRoot%/**"], "path", variables);
	expect(variables.bindings).toEqual([]);
	expect(matchesExactPath(file.unit.target.value, globs)).toBe(true);
	expect(matchesExactPath("/home/dev/repo/OUT", globs)).toBe(false);
});

it("Windows 宿主按远端 Linux 环境选择 Bash case 分支", async () => {
	const command = 'case "$MODE" in dev) echo >report;; *) echo >other;; esac';
	const host = process.platform;
	Object.defineProperty(process, "platform", { value: "win32" });
	try {
		const workspace = workspaceApprovalPaths({ bash: true, paths: path.posix, homeDirectory: "/home/dev", temporaryDirectory: "/tmp" });
		const request = await buildBashApprovalRequest(command, { command, cwd: "/app", env: { MODE: "dev" } }, { runtime: workspace });
		expect(request.units.filter(unit => unit.action === "write_redirect").map(unit => unit.target.value)).toEqual(["/app/report"]);
	} finally { Object.defineProperty(process, "platform", { value: host }); }
});

it("Bash 单根绝对路径按 Shell 路径匹配，不推断宿主盘符或临时范围", async () => {
	const r = await bashRequest('out=/reports/./log; printf ok >"$out"', 'D:/Temp/work');
	expect(r.units.find(u => u.action === "write_redirect")).toMatchObject({
		target: { kind: "path", value: "/reports/log" }, remember: false,
	});
	const decide = (...patterns: string[]) => evaluateShellGatePolicy(r, { windows: true, default_action: "allow", combinations: {}, facts: {
		protected: { action: "deny", reason: "protected", path_globs: pathGlobs(...patterns), commands: [] },
	} }, new SessionApprovalStore()).decision;
	expect(decide("/other/**").kind).toBe("allow");
	for (const host of ["D:/reports/**", "//server/share/**", "**/System32/**", "$HOME/reports/**"]) {
		expect(decide(host)).toMatchObject({ kind: "ask", items: [{ unit: { target: { value: "/reports/log" } } }] });
		expect(decide(host, "/reports/**")).toMatchObject({ kind: "deny", rule_name: "protected" });
	}
});

it("仅当宿主路径事实可能改变组合决策时才询问", async () => {
	const policy: ShellPolicyConfig = { windows: true, default_action: "allow", facts: {
		host: { path_globs: pathGlobs("C:/reports/**"), commands: [] },
		push: { commands: [{ classifier: "push", command: ["git", "push"] }] },
	}, combinations: { both: { action: "deny", reason: "both", all: ["host", "push"] } } };
	for (const [script, kind] of [['echo ok >/reports/log', 'allow'], ['git push >/reports/log', 'ask'], ['git push >C:/reports/log', 'deny']] as const) {
		const r = await bashRequest(script, 'D:/work');
		expect(evaluateShellGatePolicy(r, policy, new SessionApprovalStore()).decision.kind).toBe(kind);
	}
});

it.each(['>/reports/*.log', '>"/reports/$(date)"', '>D:log', '>//?/D:/Temp/log'])('目标不确定时仍按动态重定向检查：%s', async (redirect) => {
	const r = await bashRequest(`echo ok ${redirect}`, 'D:/work');
	expect(r.units.find(u => u.action === "write_redirect")).toMatchObject({ analysisFact: "shell.run-opaque-input", remember: false });
});

it("PID 文件名保留 Windows 临时目录约束，不推测 POSIX 挂载点", async () => {
	const request = await bashRequest('echo ok >D:/Temp/log-$$.txt; echo ok >/Temp/log-$$.txt', 'D:/work');
	const { decision } = evaluateShellGatePolicy(request, { windows: true, default_action: "allow", combinations: {}, facts: {
		logs: { action: "ask", reason: "确认日志写入", path_globs: pathGlobs("**/*.txt"), commands: [] },
		"shell.run-opaque-input": { action: "ask", reason: "确认未知目标", commands: [] },
	} }, new SessionApprovalStore());
	expect(decision).toMatchObject({ kind: "ask", items: [{ unit: { target: { value: ">/Temp/log-$$.txt" } } }] });
});

it.each(["/Temp/log", "/d/Temp/log", "D:log", "//?/D:/Temp/log"])("不猜测 Bash 到 Windows 的路径映射: %s", async (input) => {
	const request = await bashRequest(`cd "${input}" && printf ok >result.log`, "D:\\Temp\\work");
	expect(request.units.at(-1)).toMatchObject({ action: "write_redirect", analysisFact: "shell.run-opaque-input", target: { value: ">result.log" } });
});
