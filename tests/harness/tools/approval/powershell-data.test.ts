import os from "node:os";
import { expect, it } from "vitest";
import { buildPowerShellApprovalRequest } from "../../../../src/harness/tools/approval/request/powershell/parse.ts";
import { localApprovalPaths } from "../../../helpers/approval-paths.ts";
import { commandCwd, usePolicyFixture } from "./policy-fixture.ts";

const policy = usePolicyFixture();
const env = { TMP: os.tmpdir(), TMPDIR: os.tmpdir() };
async function decide(command: string, config = policy.config) {
	const request = await buildPowerShellApprovalRequest(command, { command, cwd: commandCwd, env }, localApprovalPaths);
	return policy.decide(request, config);
}

it("查询 Bun、Node 和 PowerShell 版本无需审批", async () => {
	expect((await decide("bun --version; node --version; $PSVersionTable.PSVersion.ToString()")).kind).toBe("allow");
});

it("从项目路径计算短哈希标识无需审批", async () => {
	const command = `$bytes = [Text.Encoding]::UTF8.GetBytes("pet-reader\`0$PWD"); [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).Substring(0,16).ToLowerInvariant()`;
	expect((await decide(command)).kind).toBe("allow");
});

it("指定独立用户目录后可通过标准输入运行 Bun 检查配置", async () => {
	const command = `$env:PI_CODING_AGENT_DIR = (Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString())); @'
import { hostSite } from './src/harness/workspace/site.ts';
import { loadApprovalGateConfig } from './src/harness/tools/approval/config.ts';
console.log((await loadApprovalGateConfig(hostSite)).enabled);
'@ | bun run -`;
	expect((await decide(command)).kind).toBe("allow");
});

it("设置 UTF-8 后可通过管道用项目 Python 运行脚本", async () => {
	const command = `$env:PYTHONIOENCODING='utf-8'; $OutputEncoding=[Text.UTF8Encoding]::new($false); @'
print('报告已生成')
'@ | .\\.venv\\Scripts\\python.exe -`;
	expect((await decide(command)).kind).toBe("allow");
});

it("静默批量导出时可按序号调用项目内的报告工具", async () => {
	const command = "$ProgressPreference='SilentlyContinue'; $n=0; foreach ($file in 'sales.csv','returns.csv') { $n+=1; .\\bin\\report.exe --input $file --index $n }";
	expect((await decide(command)).kind).toBe("allow");
});

it("整理发布说明时可读写并清理临时文件，后续推送仍须确认", async () => {
	const config = await policy.loadOverrides({ shell: { facts: { modify: { action: "ask", reason: "确认文件修改", commands: {
		write: { command: ["Set-Content"] }, remove: { command: ["Remove-Item"] },
	} } } } });
	const command = `$f=[IO.Path]::GetTempFileName(); try { $notes=[IO.File]::ReadAllText('CHANGELOG.md').Trim(); Set-Content -LiteralPath $f -Value $notes; git diff --stat >> $f; Get-Content $f } finally { Remove-Item -LiteralPath $f }`;
	expect((await decide(command, config)).kind).toBe("allow");
	expect(await decide(`${command}; git push`, config)).toMatchObject({ kind: "ask", items: [{ unit: { target: { value: "git push" } } }] });
});

it("通过临时文件计算规范化文本的哈希时仍保护读取来源", async () => {
	const hash = (source: string) => `$f=[IO.Path]::GetTempFileName(); try { [IO.File]::WriteAllText($f,[IO.File]::ReadAllText('${source}').Trim()); Get-FileHash -LiteralPath $f } finally { [IO.File]::Delete($f) }`;
	expect((await decide(hash("report.txt"))).kind).toBe("allow");
	expect(await decide(hash(".npmrc"))).toMatchObject({ kind: "deny", rule_name: "credential.read" });
});

it("导出补丁时，临时文件创建受目录规则约束，派生的补丁路径仍须确认", async () => {
	const command = `$f=[IO.Path]::GetTempFileName(); try { git diff > "$f.patch" } finally { Remove-Item -LiteralPath $f }`;
	expect((await decide(command)).kind).toBe("ask");
	const protectedTemp = policy.withPathFact(`${os.tmpdir().replaceAll("\\", "/")}/**`);
	expect(await decide(command, protectedTemp)).toMatchObject({ kind: "deny", rule_name: "protected" });
});
