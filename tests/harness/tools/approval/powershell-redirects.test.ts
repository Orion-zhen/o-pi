import path from "node:path";
import { expect, it } from "vitest";
import { workspaceApprovalPaths } from "../../../../src/harness/tools/approval/request/path.ts";
import { buildPowerShellApprovalRequest } from "../../../../src/harness/tools/approval/request/powershell/parse.ts";
import { resolvePathGlobs } from "../../../../src/harness/tools/approval/rules/path-match.ts";
import { evaluateShellGatePolicy } from "../../../../src/harness/tools/approval/rules/policy.ts";
import { SessionApprovalStore } from "../../../../src/harness/tools/approval/rules/store.ts";

const site = workspaceApprovalPaths({ paths: path.win32, homeDirectory: "C:\\Users\\Dev", temporaryDirectory: "C:\\Temp" });
function inspect(command: string) {
	return buildPowerShellApprovalRequest(command, { command, cwd: "C:/Temp/repo", env: {} }, site);
}
function decide(request: Awaited<ReturnType<typeof inspect>>, pattern: string) {
	const path_globs = resolvePathGlobs([pattern], { paths: path.win32, homeDirectory: site.homeDirectory, agentDirectory: "C:/Users/Dev/.pi/agent", bindings: [] });
	return evaluateShellGatePolicy(request, { windows: true, default_action: "allow", combinations: {}, facts: {
		protected: { action: "deny", reason: "protected", commands: [], path_globs },
		"shell.run-opaque-input": { action: "ask", reason: "unknown", commands: [] },
	} }, new SessionApprovalStore()).decision.kind;
}

it.each(['work\\report.log', '"$PWD/work/report.log"'])("文件系统位置不确定时保留已知候选和路径后缀：%s", async operand => {
	const request = await inspect(`Set-Location .\\build-*; Write-Output ok > ${operand}`);
	const writes = request.units.filter(u => u.action === "write_redirect");
	expect(writes.map(u => u.target)).toEqual([{ kind: "path", value: "C:/Temp/repo/work/report.log" }, { kind: "path-suffix", value: "work/report.log" }]);
	expect(writes.every(u => !u.remember && !u.effect_scope)).toBe(true);
	for (const [pattern, kind] of [
		["**\\work\\*.log", "deny"], ["C:/Temp/repo/work/report.log", "deny"], ["D:/protected/work/report.log", "ask"],
		["D:/report.log", "allow"], ["D:/work/other.log", "allow"], ["//host/share/work/report.log", "ask"],
		["$HOME/work/report.log", "ask"], ["//host/share/report.log", "allow"], ["**/work/REPORT.LOG", "allow"],
	] as const) expect(decide(request, pattern), pattern).toBe(kind);
});

it("GUID 目录变量只提供文件系统后缀，不猜测具体目录", async () => {
	const setup = `$dir=Join-Path 'C:/Temp' ('logs-' + [guid]::NewGuid().ToString('N'))`;
	const request = await inspect(`${setup}; Write-Output ok >"$dir/work/report.log"`);
	expect(request.units.filter(u => u.action === "write_redirect").map(u => u.target)).toEqual([{ kind: "path-suffix", value: "work/report.log" }]);
	expect(decide(request, "**/work/report.log")).toBe("deny");
	const move = await inspect(`${setup}; Push-Location -LiteralPath $dir; Write-Output ok > work/report.log; Pop-Location; Write-Output ok > back.log`);
	expect(move.units.filter(u => u.action === "write_redirect").map(u => u.target)).toEqual([
		{ kind: "path", value: "C:/Temp/repo/work/report.log" }, { kind: "path-suffix", value: "work/report.log" }, { kind: "path", value: "C:/Temp/repo/back.log" },
	]);
});

it("回调反复进入文件系统子目录时，不丢弃已到达的精确目录", async () => {
	const request = await inspect('Get-Process | ForEach-Object { Set-Location child }; Write-Output ok > report.log');
	expect(decide(request, "C:/Temp/repo/child/report.log")).toBe("deny");
	expect(decide(request, "D:/other/report.log")).toBe("ask");
	expect(decide(request, "**/other.log")).toBe("allow");
});

it("目录变量本身的规则按 Windows 目录的大小写和分隔符比较", async () => {
	const request = await inspect('Set-Location .\\build-*; Write-Output ok > users/dev');
	expect(decide(request, "$HOME")).toBe("ask");
});

it.each([
	'Set-Location $dir; Write-Output ok > report.log', 'Set-Location HKCU:\\Software; Write-Output ok > report.log',
	'New-PSDrive -Name X -PSProvider Registry -Root HKCU:\\; Set-Location X:\\Software; Set-Location .\\build-*; Write-Output ok > report.log',
	'Write-Output ok > "$dir/work/report.log"', 'Set-Location .\\build-*; Write-Output ok > "$dir/work/report.log"',
	...['..\\report.log', '*.log', 'file:stream', 'NUL.txt', 'name.', '"name "', '"run-$PID.log"'].map(v => `Set-Location .\\build-*; Write-Output ok > ${v}`),
])("不能证明普通文件系统后缀时保留不透明审批：%s", async command => {
	const request = await inspect(command);
	expect(decide(request, "**/unrelated")).toBe("ask");
	expect(request.units.some(u => u.target.kind === "path-suffix")).toBe(false);
});
