import { askPush, useShellPolicy } from "./policy-fixture.ts";
import { mkdir, symlink } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { hostSite } from "../../../../src/harness/workspace/site.ts";
import { loadApprovalGateConfig } from "../../../../src/harness/tools/approval/config.ts";
import { workspaceApprovalPaths } from "../../../../src/harness/tools/approval/request/path.ts";
import { buildBashApprovalRequest } from "../../../../src/harness/tools/approval/request/bash/parse.ts";
import { buildPowerShellApprovalRequest } from "../../../../src/harness/tools/approval/request/powershell/parse.ts";
import { evaluateGatePolicy } from "../../../../src/harness/tools/approval/rules/policy.ts";
import { SessionApprovalStore } from "../../../../src/harness/tools/approval/rules/store.ts";
import { authorize } from "../../../../src/harness/tools/approval/runtime/gate.ts";
import { preserveEnv } from "../../../helpers/lifecycle.ts";

const policy = useShellPolicy("opi-shell-policy-");
const { temp, setTools, setShellFacts, request, evaluate, decide, powershell } = policy;
preserveEnv("XDG_CONFIG_HOME", "TMPDIR", "TEMP");

it.each([
	['printf ok >/dev/null 2>&1', 'allow'], ['git push >/dev/null', 'ask'],
] as const)("Bash 分别检查命令和重定向：%s", async (command, kind) => {
	const decision = await decide("bash", command);
	expect(decision.kind).toBe(kind);
	if (decision.kind === "ask") expect(decision.items.map(({ unit }) => unit.target.value)).toEqual(["git push"]);
});

it.each(["braceexpand:hashall", "interactive-comments:hashall:braceexpand"])("继承默认 SHELLOPTS=%s 时只审批推送，不审批状态查询", async (SHELLOPTS) => {
	expect((await decide("bash", "git status", { SHELLOPTS })).kind).toBe("allow");
	expect(await decide("bash", "git status && git push", { SHELLOPTS })).toMatchObject(askPush);
});

it("继承 xtrace 时状态查询仍需确认", async () => {
	const status = await decide("bash", "git status", { SHELLOPTS: "braceexpand:xtrace:hashall" });
	expect(status.kind).toBe("ask");
});

it("共享规则禁止读取 Windows 用户的 rclone 凭据，不阻止查看项目样例", async () => {
	await setShellFacts({
		rclone: { action: "deny", reason: "保护 rclone 凭据", commands: {
			read: { command: ["cat"], path_globs: ["%APPDATA%/rclone/rclone.conf"] },
		} },
	});
	if (process.platform === "win32") {
		const read = await decide("bash", 'cat "$APPDATA/rclone/rclone.conf"', { APPDATA: process.env.APPDATA });
		expect(read).toMatchObject({ kind: "deny", rule_name: "rclone" });
	}
	expect((await decide("bash", "cat examples/rclone.conf")).kind).toBe("allow");
});

it("保护用户配置的规则引用未设置的目录时，配置加载报错", async () => {
	delete process.env.XDG_CONFIG_HOME;
	await setTools({ write: { facts: {
		protected: { action: "ask", reason: "保护用户配置", path_globs: ["$XDG_CONFIG_HOME/**"] },
	} } });
	await expect(loadApprovalGateConfig(hostSite)).rejects.toThrow("$XDG_CONFIG_HOME requires an absolute directory");
});

it.each(["linux", "darwin"] as const)("SSH %s 按远端平台和目录匹配审批规则", async platform => {
	process.env.XDG_CONFIG_HOME = "/host/config";
	await setShellFacts({
		service: { action: "ask", reason: "service change", commands: {
			restart: { platform: "linux", command: ["systemctl", "restart"] },
			kickstart: { platform: "darwin", command: ["launchctl", "kickstart"] },
		} },
		hidden: { action: "deny", reason: "protected", path_globs: ["$XDG_CONFIG_HOME/**", "%APPDATA%/**"],
			commands: { read: { command: ["cat"], path_globs: ["${XDG_CONFIG_HOME}/**", "$env:HOME/first", "${env:HOME}/second"] } } },
	});
	const config = await loadApprovalGateConfig({ platform, paths: path.posix, homeDirectory: "/home/dev", agentDirectory: "/home/dev/.pi/agent", async readEnvironment(names) {
		expect(names).toEqual(["XDG_CONFIG_HOME"]);
		return { XDG_CONFIG_HOME: "/remote/config" };
	} });
	async function decide(command: string) {
		const request = await buildBashApprovalRequest(command, { command, cwd: "/app", env: {} }, { runtime: workspaceApprovalPaths({ paths: path.posix, homeDirectory: "/home/dev", temporaryDirectory: "/tmp" }) });
		return evaluateGatePolicy(request, config, new SessionApprovalStore()).kind;
	}
	expect(await decide("systemctl restart example")).toBe(platform === "linux" ? "ask" : "allow");
	expect(await decide("launchctl kickstart system/example")).toBe(platform === "darwin" ? "ask" : "allow");
	for (const [file, kind] of [["/remote/config/file", "deny"], ["/host/config/file", "allow"], ["/home/dev/first", "deny"], ["/home/dev/second", "deny"]]) {
		expect(await decide(`cat ${file}`)).toBe(kind);
	}
});

it.each([
	["/repo", path.posix, "report-old-new.txt"],
	["C:/repo", path.win32, "report-new-new.txt"],
] as const)("PowerShell 在 %s 工作区按环境变量名区分赋值和插值，普通变量忽略大小写", async (cwd, paths, file) => {
	const site = workspaceApprovalPaths({ paths, homeDirectory: cwd, temporaryDirectory: `${cwd}/tmp` });
	const command = `$Name='report'; $env:Mode='new'; Write-Output ok > "$name-$env:MODE-$env:Mode.txt"`;
	const result = await buildPowerShellApprovalRequest(command, { command, cwd, env: { MODE: "old" } }, site);
	expect(result.units.filter(u => u.action === "write_redirect").map(u => u.target.value)).toEqual([`${cwd}/${file}`]);
});

it("POSIX PowerShell 只从大写 TMPDIR 推断临时文件目录", async () => {
	const site = workspaceApprovalPaths({ paths: path.posix, homeDirectory: "/home/dev", temporaryDirectory: "/tmp" });
	const command = "$f=[IO.Path]::GetTempFileName()";
	const env = { TMPDIR: "/work/tmp", tmpdir: "/other" };
	const result = await buildPowerShellApprovalRequest(command, { command, cwd: "/work", env }, site);
	expect(result.units.find(u => u.action === "write_file")?.target.value).toBe("/work/tmp/<temporary>.tmp");
});

const windows = {
	platform: "win32", paths: path.win32, homeDirectory: "C:/Users/Dev", agentDirectory: "C:/Users/Dev/.pi/agent",
	temporaryDirectory: "D:/Temp", readEnvironment: hostSite.readEnvironment,
} as const;
const windowsPaths = workspaceApprovalPaths(windows);

it("远端 PowerShell 审批使用远端盘符、工作目录和临时目录", async () => {
	const command = "Write-Output x > local.log; Write-Output x > $env:OUTFILE";
	const call = { command, cwd: "C:\\Projects\\My App", env: { OutFile: "D:\\Temp\\out.log" } };
	const request = await buildPowerShellApprovalRequest(command, call, windowsPaths);
	expect(request.cwd).toBe("C:/Projects/My App");
	const targets = request.units.filter(unit => unit.action === "write_redirect");
	expect(targets.map(unit => [unit.target.value, unit.effect_scope])).toEqual([
		["C:/Projects/My App/local.log", undefined], ["D:/Temp/out.log", "temporary"],
	]);
});

it.each(["bash", "powershell"] as const)("%s 单独推送需确认，读取环境文件后推送则拒绝", async (shell) => {
	expect((await decide(shell, "git -C repo push")).kind).toBe("ask");
	const read = shell === "bash" ? "cat" : "Get-Content";
	const decision = await decide(shell, `${read} .env; git push`);
	expect(decision).toMatchObject({ kind: "deny", rule_name: "configuration.exfiltrate" });
});

async function decideWindows(command: string, env: NodeJS.ProcessEnv = {}) {
	const request = await buildPowerShellApprovalRequest(command, { command, cwd: "C:/repo", env }, windowsPaths);
	return evaluateGatePolicy(request, await loadApprovalGateConfig(windows), new SessionApprovalStore());
}

it("Bun 从带空格的临时目录运行脚本时按展开后的路径审批", async () => {
	await setShellFacts({
		runner: { action: "deny", reason: "禁止执行临时脚本", commands: { bun: { command: ["bun"], path_globs: ["C:/Local Temp/reports/**"] } } },
	});
	const run = "$dir=Join-Path $env:TEMP reports; bun $dir/compare.ts";
	expect(await decideWindows(run, { TEMP: "C:\\Local Temp" })).toMatchObject({ kind: "deny", rule_name: "runner" });
});

const screenshot = String.raw`$target = 'D:\AICoding\gpt-protocol-reg';
cmd /c "rd /s /q \"$target\""`;

it.each([
	[screenshot, "deny"], ['$d="D:\\"; cmd /c "rd /s `"$d`""', "deny"],
	['cmd /c "rd /s `"$unknown`""', "ask"], ['$d="D:\\my project"; cmd /c "rd /s `"$d`""', "allow"], ["cmd.exe /d /C RMDIR D:\\folder /Q C:\\ /S", "deny"],
	[String.raw`cmd /c 'rd /s D:\project\..'`, "deny"], ['cmd /c rd /s $unknown', "ask"],
	['cmd /c "rd /s /q $unknown"', "ask"], ['cmd /c "rd $unknown /s"', "ask"],
	['cmd /c "rd /s $unknown D:\\"', "deny"], ['cmd /c "rd /s %target%"', "ask"],
	[String.raw`$d='D:\my project'; cmd /c rd /s $d`, "allow"], ['cmd /c rd /s build', "allow"],
	['cmd /c rd /q D:\\', "allow"], ['cmd /c echo rd /s D:\\', "allow"],
	['Write-Output \'cmd /c rd /s D:\\\'', "allow"],
] as const)("只按 cmd 内层开关和目标匹配盘根规则：%s", async (command, kind) => {
	const decision = await decideWindows(command);
	expect(decision.kind).toBe(kind);
	if (decision.kind === "deny") expect(decision.rule_name).toBe("filesystem.delete-drive-root");
	if (decision.kind === "ask") expect(decision.items.map(item => item.reason)).toContainEqual(expect.stringContaining("Possible match (filesystem.delete-drive-root)"));
});

it.each([[{ action: "ask" }, "ask"], [false, "allow"]] as const)("盘根规则可通过配置覆盖：%j", async (override, kind) => {
	await setShellFacts({ "filesystem.delete-drive-root": override });
	const decision = await decideWindows('cmd /c rd /s D:\\');
	expect(decision.kind).toBe(kind);
});

it("嵌套 PowerShell 的字面脚本按内外命令审批", async () => {
	const prefix = "powershell.exe -NoProfile -NonInteractive -Command";
	const body = "function Demo { Write-Output entered; exit 0 }; Demo; Write-Output after";
	const inspect = (script: string) => request("powershell", `${prefix} '${script}'`);
	const r = await inspect(body);
	expect((await evaluate(r)).kind).toBe("allow");
	expect(r.units.flatMap(unit => unit.commands ?? [])).toEqual(expect.arrayContaining([
		["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", body], ["demo"], ["write-output", "entered"], ["exit", "0"],
	]));
	expect(await evaluate(await inspect(body.replace("Write-Output entered", "Get-History"))))
		.toMatchObject({ kind: "deny", rule_name: "history.read" });
});

it("子 PowerShell 继承当前位置但不继承位置栈，重定向也不单独豁免", async () => {
	const r = await request("powershell", "Push-Location reports; pwsh -NoProfile -Command 'Pop-Location; Write-Output ok > result.txt'");
	const writes = r.units.filter(unit => unit.action === "write_redirect");
	expect(writes.map(unit => unit.target.value).sort()).toEqual([`${r.cwd}/reports/result.txt`, `${r.cwd}/result.txt`]);
	expect(writes.every(unit => !unit.effect_scope && unit.remember === false)).toBe(true);
});

it.each([
	"pwsh -NoProfile -Command $unknown", "pwsh -NoProfile -File $unknown", "pwsh -NoProfile -File -", "pwsh -NoProfile -Command '-'", "pwsh -Command 'Write-Output ok; exit 0'",
	`powershell.exe -NoProfile -Command 'Write-Output "one two"'`, "git push; pwsh -NoProfile -Command 'if ('",
])("不能证明子脚本或原生传参边界时仍询问：%s", async command => {
	expect((await powershell(command)).kind).toBe("ask");
});

it("PowerShell 只按实际调用审批函数，不阻止仅定义函数的脚本", async () => {
	const define = "function Show-History { Get-History }";
	expect((await powershell(`${define}; Get-Date`)).kind).toBe("allow");
	expect(await powershell(`${define}; Show-History`))
		.toMatchObject({ kind: "deny", rule_name: "history.read" });
});

it("PowerShell 重定向到受保护文件时拒绝，无法确定写入目标时询问", async () => {
	await setShellFacts({
		lockfile: { action: "deny", reason: "锁文件不可手工修改", path_globs: ["**/bun.lock"] },
	});
	expect(await powershell("Write-Output ok >> bun.lock"))
		.toMatchObject({ kind: "deny", rule_name: "lockfile" });
	expect((await powershell("Write-Output ok >> $log")).kind).toBe("ask");
});

it("PowerShell 的 PID 重定向按数字文件名匹配，不记忆具体文件", async () => {
	await setShellFacts({
		protected: { action: "deny", reason: "保护报告", path_globs: ["C:/reports/run-314.log"] },
	});
	const config = await loadApprovalGateConfig(windows);
	const inspect = (command: string) => buildPowerShellApprovalRequest(command, { command, cwd: "C:/repo", env: { OUT: "C:/reports" } }, windowsPaths);
	const decide = (r: Awaited<ReturnType<typeof inspect>>) => evaluateGatePolicy(r, config, new SessionApprovalStore()).kind;
	for (const command of ['Write-Output ok > "$env:OUT/run-$PID.log"', 'Write-Output ok >> "C:/reports/run-${pId}.log"', 'Write-Output ok >"C:/reports/run-$Pid.log"']) {
		const r = await inspect(command);
		expect(r.units.find(u => u.action === "write_redirect")?.remember).toBe(false);
		expect(decide(r)).toBe("deny");
	}
	for (const word of ['"D:/reports/run-$PID.log"', '"C:/reports/log-$PID.log"', "'C:/reports/run-$PID.log'", '"C:/reports/run-`$PID.log"']) {
		expect(decide(await inspect(`Write-Output ok > ${word}`)), word).toBe("allow");
	}
	for (const word of ['"$unknown/run-$PID.log"', '"C:/reports/$PID/out.log"', '"run-$PID-$PID.log"', '"run-$PID*.log"', '"//server/share-$PID"']) {
		expect(decide(await inspect(`Write-Output ok > ${word}`)), word).toBe("ask");
	}
	const mixed = await inspect('Set-Location $unknown; Write-Output ok > "run-$PID.log"');
	expect(decide(mixed)).toBe("ask");
});

it("PowerShell 批量脚本超出分析预算时必须询问且不可记忆", async () => {
	const script = Array.from({ length: 300 }, (_, i) => `Get-FileHash 'artifacts/part-${i}.zip'`).join("\n");
	const batch = await request("powershell", script);
	const decision = await evaluate(batch);
	expect(decision.kind).toBe("ask");
	if (decision.kind === "ask") expect(policy.store.prepareGrant(batch, decision.items.map(({ unit }) => unit))).toBeUndefined();
});

it.each(["bash", "powershell"] as const)("%s 未命中规则时遵循共享默认动作", async (shell) => {
	const status = await request(shell, "git status");
	expect((await evaluate(status)).kind).toBe("allow");
	await setTools({ shell: { default_action: "ask" } });
	expect((await evaluate(status)).kind).toBe("ask");
});

it("临时目录经过符号链接时，Git 清理只豁免原路径和真实路径的后代", async () => {
	const root = path.join(temp.path, "real"), link = path.join(temp.path, "alias");
	await mkdir(root);
	await symlink(root, link, "junction");
	process.env[process.platform === "win32" ? "TEMP" : "TMPDIR"] = link;
	const runtime = workspaceApprovalPaths(hostSite);
	const command = "git clean -fd";
	const clean = async (cwd: string) => evaluate(await buildBashApprovalRequest(command, { command, cwd, env: {} }, { runtime }));
	for (const dir of [link, root]) {
		expect((await clean(path.join(dir, "repo"))).kind).toBe("allow");
		expect((await clean(dir)).kind).toBe("ask");
		expect((await clean(`${dir}-other`)).kind).toBe("ask");
	}
});

it.each(["bash", "powershell"] as const)("%s 只对临时工作区内的硬重置豁免询问", async shell => {
	expect((await decide(shell, "git -C repo reset --hard")).kind).toBe("allow");
	expect((await decide(shell, "git -C .. reset --hard")).kind).toBe("ask");
	const env = { GIT_INDEX_FILE: path.resolve("workspace", "index") };
	expect((await decide(shell, "git -C repo reset --hard", env)).kind).toBe("ask");
});

it.each(["bash", "powershell"] as const)("%s 在脚本改选 Git 索引后不再授予临时豁免", async shell => {
	const assign = shell === "bash" ? "export GIT_INDEX_FILE=index" : "$env:GIT_INDEX_FILE='index'";
	expect((await decide(shell, `${assign}; git clean -fd`)).kind).toBe("ask");
	const local = shell === "bash" ? "report=draft" : "$report='draft'";
	expect((await decide(shell, `${local}; git clean -fd`)).kind).toBe("allow");
});

it("PowerShell 可以连续筛选文件，按变量读取配置并推送时仍拒绝", async () => {
	const query = "Get-ChildItem src -File | Where-Object { $_.Extension -eq '.ts' } | Sort-Object Name";
	expect((await powershell(query)).kind).toBe("allow");
	const publish = "$name='.env.' + $env:MODE; Get-Content $name; git push";
	expect(await powershell(publish, { MODE: "production" })).toMatchObject({ kind: "deny", rule_name: "configuration.exfiltrate" });
});

it("筛选 Git 差异时，管道规则可匹配 Select-String 的上下文行数", async () => {
	const r = await request("powershell", "git diff -- src | Select-String -Pattern TODO -Context 3,4");
	expect((await evaluate(r)).kind).toBe("allow");

	await setShellFacts({
		context: { action: "deny", reason: "限制差异上下文", commands: { diff: {
			pipeline: [["git", "diff"], { command: ["select-string"], arg_globs: ["4"] }],
		} } },
	});
	expect(await evaluate(r)).toMatchObject({ kind: "deny", rule_name: "context" });
});

it("PowerShell 按退出码结束失败分支，继续审批成功路径", async () => {
	const guard = "if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }";
	for (const [command, expected] of [
		[`bun run typecheck; ${guard}; git diff --check`, "allow"],
		[`bun run typecheck; ${guard}; git push`, "ask"],
	] as const) {
		expect((await powershell(command)).kind, command).toBe(expected);
	}
});

it("多行标准输入按外层命令审批，双引号中的 PowerShell 命令仍受检查", async () => {
	const command = "@'\nimport { inspect } from './repo.ts';\nconsole.log(inspect());\n'@ | bun run -";
	const script = await request("powershell", command);
	expect((await evaluate(script)).kind).toBe("allow");
	const expanded = await powershell('@"\nHistory: $(Get-History)\n"@ | Out-String');
	expect(expanded).toMatchObject({ kind: "deny", rule_name: "history.read" });

	await setShellFacts({
		runner: { action: "ask", reason: "确认执行脚本", commands: { bun: { command: ["bun", "run", "-"], exact: true } } },
		lockfile: { action: "deny", reason: "不得覆盖锁文件", path_globs: ["**/bun.lock"] },
	});
	expect(await evaluate(script)).toMatchObject({ kind: "ask", items: [{ reason: "确认执行脚本" }] });
	const redirect = await powershell(`${command} > bun.lock`);
	expect(redirect).toMatchObject({ kind: "deny", rule_name: "lockfile" });
});

it.each([["bash", true], ["powershell", false]] as const)("%s 技能路径改写后，按现有策略提供会话授权", async (shell, canRemember) => {
	const config = await loadApprovalGateConfig(hostSite);
	config.tools.shell.facts.report = { action: "ask", reason: "确认报告查询", commands: [{ classifier: "diff", command: ["git", "diff"] }] };
	const source = "git diff -- 'skill://demo/report.txt'";
	const resolved = path.join(temp.path, "skills", "demo", "report.txt").replaceAll("\\", "/");
	const inspected = await request(shell, `git diff -- '${resolved}'`, {}, source);
	let offered: boolean | undefined;
	await authorize(inspected, config, new SessionApprovalStore(), async (_decision, options) => {
		offered = options.includes("Allow for session");
		return { kind: "denied" };
	});
	expect(offered).toBe(canRemember);
});

it("共享规则不共享会话批准记录", async () => {
	const config = await loadApprovalGateConfig(hostSite);
	const bash = await request("bash", "git push");
	const ps = await request("powershell", "git push");
	policy.store.prepareGrant(bash, bash.units)?.();
	expect(evaluateGatePolicy(bash, config, policy.store).kind).toBe("allow");
	expect(evaluateGatePolicy(ps, config, policy.store).kind).toBe("ask");
});

it("事实级 shell 限定只在 PowerShell 中应用 match_all", async () => {
	await setShellFacts({
		"review.powershell": { shell: "powershell", match_all: true, action: "ask", reason: "Review PowerShell calls." },
	});
	expect(await powershell("git status")).toMatchObject({ kind: "ask", items: [{ reason: "Review PowerShell calls." }] });
	expect((await decide("bash", "git status")).kind).toBe("allow");
});

it("按 shell 配置发布规则：打标签或写变更日志需审批，Bash 发布推送被拒绝", async () => {
	await setTools({ shell: {
		facts: { prepare: { action: "ask", reason: "确认发布", commands: {
			tag: { shell: "bash", command: ["git", "tag"] }, notes: { shell: "powershell", pipeline: [["git", "log"], ["tee", "CHANGELOG.md"]] },
		} } },
		combinations: { review: { shell: "bash", all: ["prepare", "release"], action: "deny", reason: "Review release" } },
	} });
	const tag = "git tag v1.0", notes = "git log --oneline | tee CHANGELOG.md";
	for (const [command, bash, ps] of [
		[tag, "ask", "allow"],
		[notes, "allow", "ask"],
		[`${tag}; ${notes}; git push --tags`, "deny", "ask"],
	] as const) {
		expect((await decide("bash", command)).kind, command).toBe(bash);
		expect((await powershell(command)).kind, command).toBe(ps);
	}
});
