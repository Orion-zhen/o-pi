import "./fixture.ts";
import { mkdir, writeFile } from "node:fs/promises";
import type { LookupAddress } from "node:dns";
import dns from "node:dns/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import type { GateContext } from "../../../../src/harness/session/tools/context.ts";
import type { ToolCallEvent } from "../../../../src/harness/session/events.ts";
import { createSessionEvents } from "../../../../src/harness/session/events.ts";
type ToolCallEventResult = { block: boolean; reason: string };
import { localSession } from "../../../../src/harness/runtime/workspace-bindings/local.ts";
import { bindShellTools } from "../../../../src/harness/tools/shell/register.ts";
import { loadedSkill } from "../shell/fixture.ts";
import { createApprovalGate, type ApprovalPresenter } from "../../../../src/harness/tools/approval/session.ts";
import { localApprovalPaths } from "../../../helpers/approval-paths.ts";
import { APPROVAL_STATUS_CHANNEL } from "../../../../src/harness/tools/approval/events.ts";
import { approvalText, approvalTarget, targetApprovalDetails } from "../../../../src/harness/tools/approval/presentation.ts";
import { answerForChoice } from "../../../../src/harness/tools/approval/runtime/interaction.ts";
import { SessionApprovalStore } from "../../../../src/harness/tools/approval/rules/store.ts";
import { buildBashApprovalRequest } from "../../../../src/harness/tools/approval/request/bash/parse.ts";
import { buildPowerShellApprovalRequest } from "../../../../src/harness/tools/approval/request/powershell/parse.ts";
import { buildFileApprovalRequest, type ApprovalToolCall } from "../../../../src/harness/tools/approval/request/tools.ts";
import type { ApprovalRequest } from "../../../../src/harness/tools/approval/types.ts";
import { readPrivateNetworkGrant } from "../../../../src/harness/tools/web/network/private-network-grant.ts";
import { captureTools } from "../../../helpers/tools.ts";
import { useTestConfigs, preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

let dir: string;
const temp = useTempDir("o-pi-approval-gate-");
const configFile = useTestConfigs();
preserveEnv("NODE_ENV", "OPI_REPORT", "CDPATH", "BASH_ENV", "DEPLOY_TOKEN");

beforeEach(async () => {
	process.env.NODE_ENV = "production";
	dir = temp.path;
	await writeFile(configFile("shell-tools"), JSON.stringify({ environment: { inherit: true, remove_name_regex: ["^(?!(PATH|HOME|TEMP|TMP|SystemRoot|USERPROFILE|OPI_REPORT|BASH_ENV|CDPATH)$).+"] } }));
	await writeFile(configFile("web-tools"), JSON.stringify({ network: { proxy: { enabled: false }, fake_ip_ranges: [] } }));
});

describe("approval gate", () => {
	it("审批和执行复用过滤后的环境，授权期间宿主变化不影响本次调用", async () => {
		process.env.OPI_REPORT = "approved";
		delete process.env.BASH_ENV;
		await writeFile(configFile("approval-gate"), '{"tools":{"shell":{"default_action":"ask"}}}');
		await mkdir(path.join(dir, "build"));
		const event = { type: "tool_call", toolName: "bash", toolCallId: "env-snapshot",
			input: { command: 'printf "%s/%s" "$OPI_REPORT" "${PWD##*/}"', workdir: "build" },
		} as const;
		const ui = fakeUi(["Allow once"], undefined, () => { process.env.OPI_REPORT = "changed"; });
		const select = vi.spyOn(ui, "approval");
		const context = ctx(ui);
		const { registered, gate } = setupGate([], context.ui.approval);
		expect(await gate.beforeCall(event, gateContext(context))).toBeUndefined();
		expect(select.mock.calls[0]?.[0].detail).toMatchObject({ environment: { OPI_REPORT: "approved" } });
		expect(JSON.stringify(event.input)).not.toContain("approved");
		const tool = registered.find(tool => tool.name === event.toolName);
		if (!tool) throw new Error("Missing Bash");
		const result = await tool.execute(event.toolCallId, event.input, undefined, undefined, context);
		expect(result.content[0]?.text).toContain("approved/build");
		expect(result.content[0]?.text).not.toContain("changed");
	});

	it.runIf(process.platform === "win32")("PowerShell 仅对整段无法执行的差异查询跳过询问，显式拒绝仍生效", async () => {
		const ui = fakeUi(["Deny"]), context = ctx(ui);
		const inspect = (command: string) => handle({ ...bash(command), toolName: "powershell" }, context);
		const config = configFile("approval-gate"), invalid = "git diff -- src/{index,main}.ts";
		await writeFile(config, '{"tools":{"shell":{"default_action":"ask"}}}');
		expect(await inspect(invalid)).toBeUndefined();
		expect(ui.selectCalls).toBe(0);
		expect(await inspect("git diff -- 'src/{index,main}.ts'")).toMatchObject({ block: true });
		expect(ui.selectCalls).toBe(1);

		await writeFile(config, '{"tools":{"shell":{"facts":{"blocked":{"match_all":true,"action":"deny","reason":"禁用 Shell"}}}}}');
		expect(await inspect(invalid)).toMatchObject({ block: true, reason: expect.stringContaining("禁用 Shell") });
	});

	it.runIf(process.platform === "win32")("PowerShell 静态管道匹配独立规则，动态命令不复用会话授权", async () => {
		const event = (command: string) => ({ ...bash(command), toolName: "powershell" as const });
		await writeFile(configFile("approval-gate"), JSON.stringify({ tools: { shell: { facts: { pipeline: {
			action: "deny", reason: "blocked pipeline", commands: { pair: { shell: "powershell", pipeline: [["Get-Item"], ["Out-String"]] } },
		} } } } }));
		const ui = fakeUi(["Allow for session", "Deny"]), context = ctx(ui), handler = captureGate();
		expect(await handler(event("GET-item a | Out-String"), context)).toMatchObject({ block: true, reason: expect.stringContaining("blocked pipeline") });
		expect(await handler(event("function Report { Get-Item a | Out-String }; if ($run) { Report }"), context))
			.toMatchObject({ block: true, reason: expect.stringContaining("blocked pipeline") });
		expect(await handler(event("git push"), context)).toBeUndefined();
		expect(await handler(event("git push"), context)).toBeUndefined();
		expect(await handler(event("Write-Output $env:OPI_REPORT"), context)).toBeUndefined();
		expect(ui.selectCalls).toBe(1);
		expect(await handler(event("& $env:OPI_REPORT"), context)).toMatchObject({ block: true });
		expect(ui.selectOptions.at(-1)).not.toContain("Allow for session");
		expect(ui.selectCalls).toBe(2);
	});

	it.runIf(process.platform === "win32")("PowerShell 交付执行时复用已批准的环境和工作目录", async () => {
		process.env.OPI_REPORT = "before";
		await mkdir(path.join(dir, "sub"));
		const context = ctx(fakeUi(["Allow once"], undefined, () => { process.env.OPI_REPORT = "after"; }));
		const event = { type: "tool_call", toolName: "powershell", toolCallId: "snapshot", input: { command: "(Get-Location).Path; $env:OPI_REPORT", workdir: "sub" } } as const;
		const { registered, gate } = setupGate([], context.ui.approval);
		expect(await gate.beforeCall(event, gateContext(context))).toBeUndefined();
		const tool = registered.find(tool => tool.name === event.toolName);
		if (!tool) throw new Error("Missing PowerShell");
		const result = await tool.execute(event.toolCallId, event.input, undefined, undefined, context);
		expect(result.content[0]?.text).toContain(path.join(dir, "sub"));
		expect(result.content[0]?.text).toContain("before");
		expect(result.content[0]?.text).not.toContain("after");
	});

	it.runIf(process.platform === "win32").each(["skill://demo/notes.txt", "**/private-docs/notes.txt"])("审批可按技能逻辑地址或实际文件拦截 PowerShell 读取：%s", async (pattern) => {
		const root = path.join(dir, "private-docs");
		await mkdir(root);
		await writeFile(path.join(root, "notes.txt"), "private");
		await writeFile(configFile("approval-gate"), JSON.stringify({ tools: { shell: { facts: { private: {
			action: "deny", reason: "禁止读取私有笔记", commands: { read: { command: ["Get-Content"], arg_globs: [pattern] } },
		} } } } }));
		const context = ctx(fakeUi([]));
		context.sessionManager.getBranch = () => loadedSkill(root);
		const event = { type: "tool_call", toolName: "powershell", toolCallId: "skill-read", input: { command: "Get-Content 'skill://demo/notes.txt'" } } as const;
		expect(await handle(event, context)).toEqual({ block: true, reason: 'Blocked by Approval Gate rule "private": 禁止读取私有笔记' });
	});

	it.runIf(process.platform === "win32").each(["skill://demo/report log.txt", "**/skill root/report log.txt"])("嵌套重定向按逻辑或实际目标审批：%s", async (pattern) => {
		const root = path.join(dir, "skill root");
		await mkdir(root);
		await writeFile(path.join(root, "report log.txt"), "before");
		await writeFile(configFile("approval-gate"), JSON.stringify({ tools: { shell: { facts: { report: {
			action: "deny", reason: "保留原始报告", path_globs: [pattern],
		} } } } }));
		const context = ctx(fakeUi([]));
		context.sessionManager.getBranch = () => loadedSkill(root);
		const event = { type: "tool_call", toolName: "powershell", toolCallId: "skill-log", input: { command: "if ($env:PI_SESSION_ID) { Write-Output $env:PI_SESSION_ID >>'skill://demo/report log.txt' }" } } as const;
		expect(await handle(event, context)).toEqual({ block: true, reason: 'Blocked by Approval Gate rule "report": 保留原始报告' });
	});

	it("环境过滤后缺失的普通变量按未设置解析，approval-check 与工具决策一致", async () => {
		process.env.OPI_REPORT = "host-report";
		await writeFile(configFile("shell-tools"), '{"environment":{"inherit":false}}');
		await writeFile(configFile("approval-gate"), JSON.stringify({ tools: { shell: { facts: { fallback: {
			action: "deny", reason: "protected", path_globs: [`${dir.replaceAll("\\", "/")}/fallback`],
		} } } } }));
		const command = 'echo >"${OPI_REPORT:-fallback}"';
		const context = ctx(fakeUi([]));
		expect(await handle(bash(command), context)).toMatchObject({ block: true, reason: expect.stringContaining("fallback") });
		const check = setupGate().gate.command.handler;
		const notify = vi.spyOn(context.ui, "notify");
		if (!check) throw new Error("missing approval-check");
		await check(command, gateContext(context));
		expect(notify).toHaveBeenCalledWith(expect.stringContaining("Decision: deny"), "warning");
		expect(notify).toHaveBeenCalledWith(expect.stringContaining("fallback <- path_globs"), "warning");
	});

	it("不受管理的工具不加载审批配置", async () => {
		await writeFile(configFile("approval-gate"), "{ invalid");
		const handler = captureGate();
		expect(await handler({ type: "tool_call", toolCallId: "read", toolName: "read", input: { path: "file" } }, ctx(fakeUi([]))))
			.toBeUndefined();
		await expect(handler(bash("echo hello"), ctx(fakeUi([])))).rejects.toThrow();
	});

	it("禁用审批在请求解析和 DNS 检查前返回", async () => {
		const lookup = vi.spyOn(dns, "lookup").mockRejectedValue(new Error("unexpected DNS"));
		try {
			await writeFile(configFile("approval-gate"), '{ "enabled": false }');
			const handler = captureGate();
			const event = webfetch("http://approval.invalid/private");
			expect(await handler(event, ctx(fakeUi([])))).toBeUndefined();
			expect(lookup).not.toHaveBeenCalled();
			expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
		} finally {
			lookup.mockRestore();
		}
	});

	it.each(["approved", "denied", "error"] as const)("审批状态事件成对发送: %s", async (outcome) => {
		const emitted: Array<{ channel: string; data: unknown }> = [];
		const ui = fakeUi([outcome === "approved" ? "Allow once" : "Deny"], undefined, () => {
			if (outcome === "error") throw new Error("UI unavailable");
		});
		const handler = captureGate(emitted);
		const event = webfetch("http://10.0.0.1/private");
		const pending = handler(event, ctx(ui));
		if (outcome === "error") await expect(pending).rejects.toThrow();
		else await pending;
		expect(emitted).toEqual([
			{ channel: APPROVAL_STATUS_CHANNEL, data: { type: "requested", toolCallId: event.toolCallId, toolName: event.toolName } },
			{ channel: APPROVAL_STATUS_CHANNEL, data: { type: "resolved", toolCallId: event.toolCallId, outcome: outcome === "approved" ? "approved" : "denied" } },
		]);
		expect(readPrivateNetworkGrant(event.input) !== undefined).toBe(outcome === "approved");
	});

	it.each([
		["用户拒绝", ["Deny"], true, undefined],
		["用户附带指令拒绝", ["Deny with instruction"], true, "open a PR instead"],
		["无 UI", [], false, undefined],
	] as const)("%s 时 fail closed", async (_name, choices, interactive, instruction) => {
		const ui = fakeUi([...choices], instruction);
		const result = await handle(bash("git push origin main"), ctx(ui, interactive));
		expect(result?.block).toBe(true);
		expect(ui.selectCalls).toBe(interactive ? 1 : 0);
		if (instruction) expect(result?.reason).toContain(instruction);
	});

	it("复合命令只触发一次审批，同时展示覆盖和继承的原因", async () => {
		await writeFile(configFile("approval-gate"), JSON.stringify({ tools: { shell: { facts: {
			release: { reason: "请确认远端仓库和分支。" },
		} } } }));
		const ui = fakeUi(["Allow once"]);
		const select = vi.spyOn(ui, "approval");
		// 临时目录内的 git clean 可豁免；此处验证普通工作区的复合审批。
		expect(await handle(bash("git push origin main && git clean -fd"), { ...ctx(ui), cwd: systemPath("workspace") })).toBeUndefined();
		expect(select).toHaveBeenCalledTimes(1);
		expect(select.mock.calls[0]?.[1].items.map(item => item.reason)).toEqual(expect.arrayContaining(["请确认远端仓库和分支。", "确认清理范围"]));
	});

	it("会话只放行同一目录内已批准的子命令", async () => {
		const ui = fakeUi(["Allow for session", "Deny", "Deny"]);
		const handler = captureGate();
		const context = ctx(ui);
		expect(await handler(bash("echo first && git push origin main"), context)).toBeUndefined();
		expect(await handler(bash("echo changed && git push origin main"), context)).toBeUndefined();
		expect(await handler(bash("git push origin dev"), context)).toMatchObject({ block: true });
		const cwd = path.join(dir, "other");
		await mkdir(cwd);
		expect(await handler(bash("git push origin main"), { ...context, cwd })).toMatchObject({ block: true });
		expect(ui.selectCalls).toBe(3);
	});

	it("同一命令改用启动脚本后需重新审批", async () => {
		delete process.env.BASH_ENV;
		const handler = captureGate();
		const ui = fakeUi(["Allow for session", "Deny"]);
		const context = ctx(ui);
		expect(await handler(bash("git push origin main"), context)).toBeUndefined();
		process.env.BASH_ENV = path.join(dir, "init.sh");
		expect(await handler(bash("git push origin main"), context)).toMatchObject({ block: true });
		expect(ui.selectCalls).toBe(2);
	});

	it("有待审批单元不能精确记忆时仅允许单次放行", async () => {
		const handler = captureGate();
		const ui = fakeUi(["Allow once", "Deny"]);
		const context = ctx(ui);
		expect(await handler(bash('read output; git push origin main >"$output"'), context)).toBeUndefined();
		expect(ui.selectOptions[0]).toEqual(["Allow once", "Deny", "Deny with instruction"]);
		expect(await handler(bash("git push origin main"), context)).toMatchObject({ block: true });
		expect(ui.selectCalls).toBe(2);
	});

	it("已由 request builder 证明的临时目录脚本不触发审批", async () => {
		const ui = fakeUi([]);
		expect(await handle(bash(`tmpdir=$(mktemp -d)\nprintf content > "$tmpdir/result"\nrm -rf "$tmpdir"`), ctx(ui))).toBeUndefined();
		expect(ui.selectCalls).toBe(0);
	});

	it("write 写入运行时临时目录后代不触发审批", async () => {
		const ui = fakeUi([]);
		expect(await handle(write(path.join(dir, "file")), ctx(ui))).toBeUndefined();
		expect(ui.selectCalls).toBe(0);
	});

	it.each([
		[{}, 0, false],
		[{ tools: { webfetch: { default_action: "ask" } } }, 1, false],
		[{ tools: { webfetch: { facts: { "no-fetch": { action: "deny", match_all: true, reason: "offline" } } } } }, 0, true],
	] as const)("公网 webfetch 遵循工具策略且不签发私网授权: %j", async (config, prompts, blocked) => {
		await writeFile(configFile("approval-gate"), JSON.stringify(config));
		const event = webfetch("https://8.8.8.8/docs");
		const ui = fakeUi(["Allow once"]);
		expect((await handle(event, ctx(ui)))?.block === true).toBe(blocked);
		expect(ui.selectCalls).toBe(prompts);
		expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
	});

	it("同一会话的文件授权只匹配原工具和路径；新拒绝规则立即生效", async () => {
		const file = systemPath("project", "app.conf");
		const config = configFile("approval-gate");
		await writeFile(config, JSON.stringify({ tools: { write: { default_action: "ask" }, edit: { default_action: "ask" } } }));
		const handler = captureGate();
		const ui = fakeUi(["Allow for session", "Deny", "Deny"]);
		const context = ctx(ui);
		expect(await handler(write(file), context)).toBeUndefined();
		expect(await handler(write(file), context)).toBeUndefined();
		expect(await handler(edit(file), context)).toMatchObject({ block: true });
		expect(await handler(write(`${file}.bak`), context)).toMatchObject({ block: true });
		await writeFile(config, JSON.stringify({ tools: { write: { facts: { locked: { match_all: true, action: "deny", reason: "Files are read-only." } } } } }));
		expect(await handler(write(file), context)).toMatchObject({ block: true, reason: 'Blocked by Approval Gate rule "locked": Files are read-only.' });
		expect(ui.selectCalls).toBe(3);
	});

	it("可按工具为技能路径配置不同动作", async () => {
		const path_globs = ["skill://**"];
		await writeFile(configFile("approval-gate"), JSON.stringify({ tools: {
			write: { facts: { "skill-modification": { path_globs, action: "ask", reason: "Review changes to agent skills." } } },
			edit: { facts: { "skill-modification": { path_globs, action: "deny", reason: "locked" } } },
		} }));
		const handler = captureGate();
		const ui = fakeUi(["Allow once"]);
		const sessionManager = SessionManager.inMemory(dir);
		for (const entry of loadedSkill(dir)) if (entry.type === "custom") sessionManager.appendCustomEntry(entry.customType, entry.data);
		const context = { ...ctx(ui), sessionManager };
		expect(await handler(write("skill://demo/SKILL.md"), context)).toBeUndefined();
		expect(await handler(edit("skill://demo/SKILL.md"), context)).toMatchObject({ block: true, reason: expect.stringContaining("locked") });
		expect(ui.selectCalls).toBe(1);
	});

	it("仅拒绝公网的规则不影响私网审批", async () => {
		await writeFile(configFile("approval-gate"), JSON.stringify({ tools: { webfetch: { facts: {
			"no-public": { action: "deny", network_scope: "public", reason: "intranet only" },
		} } } }));
		const handler = captureGate();
		const ui = fakeUi(["Allow once"]);
		expect(await handler(webfetch("https://8.8.8.8/docs"), ctx(ui))).toMatchObject({ block: true, reason: expect.stringContaining("no-public") });
		const event = webfetch("http://10.0.0.1/docs");
		expect(await handler(event, ctx(ui))).toBeUndefined();
		expect(ui.selectCalls).toBe(1);
		expect(readPrivateNetworkGrant(event.input)).toBeDefined();
	});

	it("同一 origin 的公网会话放行不覆盖新的私网审批", async () => {
		await writeFile(configFile("approval-gate"), '{"tools":{"webfetch":{"default_action":"ask"}}}');
		const resolver: { lookup(host: string, options: { all: true }): Promise<LookupAddress[]> } = dns;
		const lookup = vi.spyOn(resolver, "lookup");
		try {
			lookup.mockResolvedValueOnce([{ address: "8.8.8.8", family: 4 }]).mockResolvedValueOnce([{ address: "10.0.0.1", family: 4 }]);
			const handler = captureGate();
			const ui = fakeUi(["Allow for session", "Deny"]);
			const url = "http://service.test/docs";
			expect(await handler(webfetch(url), ctx(ui))).toBeUndefined();
			const event = webfetch(url);
			expect(await handler(event, ctx(ui))).toMatchObject({ block: true });
			expect(ui.selectCalls).toBe(2);
			expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
		} finally { lookup.mockRestore(); }
	});

	it("预检 DNS 失败不继续执行未分类的请求", async () => {
		const lookup = vi.spyOn(dns, "lookup").mockRejectedValue(new Error("lookup failed"));
		try {
			const event = webfetch("http://service.test/");
			expect(await handle(event, ctx(fakeUi([])))).toMatchObject({ block: true, reason: expect.stringContaining("DNS_FAILED") });
			expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
		} finally { lookup.mockRestore(); }
	});

	it("webfetch 直连回环无需审批，并为当前调用固定地址", async () => {
		const ui = fakeUi([]);
		const event = webfetch("http://127.0.0.1:8080/private");
		const handler = captureGate();

		expect(await handler(event, ctx(ui))).toBeUndefined();
		expect(ui.selectCalls).toBe(0);
		expect(readPrivateNetworkGrant(event.input)).toEqual({
			scope: "loopback",
			origin: "http://127.0.0.1:8080",
			hostname: "127.0.0.1",
			addresses: [{ address: "127.0.0.1", family: 4 }],
		});
		expect(JSON.stringify(event.input)).toBe('{"url":"http://127.0.0.1:8080/private"}');
	});

	it("可单独拒绝直连回环", async () => {
		await writeFile(configFile("approval-gate"), JSON.stringify({ tools: { webfetch: { facts: {
			"no-loopback": { network_scope: "loopback", action: "deny", reason: "Local services are private." },
		} } } }));
		const event = webfetch("http://[::1]/");
		expect(await handle(event, ctx(fakeUi([])))).toMatchObject({ block: true, reason: 'Blocked by Approval Gate rule "no-loopback": Local services are private.' });
		expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
	});

	it("通过代理访问回环仍按私网询问", async () => {
		await writeFile(configFile("web-tools"), JSON.stringify({ network: { proxy: { enabled: true, http_proxy: "http://proxy.test" } } }));
		const event = webfetch("http://127.0.0.2/");
		const ui = fakeUi(["Allow once"]);
		expect(await handle(event, ctx(ui))).toBeUndefined();
		expect(ui.selectCalls).toBe(1);
		expect(readPrivateNetworkGrant(event.input)?.scope).toBe("private");
	});

	it("webfetch 私网 origin 可按会话记忆并为每次调用重新签发授权", async () => {
		const ui = fakeUi(["Allow for session", "Deny"]);
		const handler = captureGate();
		const first = webfetch("http://10.0.0.1:8080/first");
		const second = webfetch("http://10.0.0.1:8080/second");

		expect(await handler(first, ctx(ui))).toBeUndefined();
		expect(await handler(second, ctx(ui))).toBeUndefined();
		expect(ui.selectCalls).toBe(1);
		expect(readPrivateNetworkGrant(first.input)).toBeDefined();
		expect(readPrivateNetworkGrant(second.input)).toBeDefined();
		const other = webfetch("http://10.0.0.1:9090/first");
		expect(await handler(other, ctx(ui))).toMatchObject({ block: true });
		expect(readPrivateNetworkGrant(other.input)).toBeUndefined();
	});

	it("webfetch 私网 URL 在无 UI 时保持阻止且不签发授权", async () => {
		const event = webfetch("http://10.0.0.1/private");
		const result = await handle(event, ctx(fakeUi([]), false));
		expect(result).toMatchObject({ block: true, reason: expect.stringContaining("Approval required") });
		expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
	});

	it("非交互 allow 策略为 webfetch 私网调用签发授权", async () => {
		const configPath = configFile("approval-gate");
		await writeFile(configPath, '{ "ui": { "non_interactive": "allow" } }');
		const handler = captureGate();
		const event = webfetch("http://10.0.0.1/private");

		expect(await handler(event, ctx(fakeUi([]), false))).toBeUndefined();
		expect(readPrivateNetworkGrant(event.input)).toBeDefined();
	});

	it("组合拒绝时不询问，只返回规则 ID 和配置原因", async () => {
		const reason = "项目配置不得对外传输。";
		await writeFile(configFile("approval-gate"), JSON.stringify({ tools: { shell: {
			facts: { settings: { commands: { read: { command: ["cat"], arg_globs: ["**/.env.local"] } } } },
			combinations: { publish: { all: ["settings", "release"], action: "deny", reason } },
		} } }));
		const ui = fakeUi([]);
		const result = await handle(bash("cat project/.env.local; git push origin private-branch"), ctx(ui));
		expect(result).toEqual({ block: true, reason: `Blocked by Approval Gate rule "publish": ${reason}` });
		expect(ui.selectCalls).toBe(0);
	});

	it.each(["bash", "write", "edit"] as const)("%s 的审批内容移除控制序列并保留 Unicode", async (tool) => {
		const payload = "审批内容\u001b[2J中文\u001b]0;injected-title\u0007\u001b_Ginjected-image\u001b\\\u001b]0;first\u001b\\保留\u001b]0;second\u001b\\";
		const event = tool === "bash" ? bash(`echo '${payload}'`)
			: tool === "write" ? { type: "tool_call" as const, toolName: tool, toolCallId: "write-preview", input: { path: "skill://demo/\u001b[2J文件", content: payload } }
				: { type: "tool_call" as const, toolName: tool, toolCallId: "edit-preview", input: { path: "skill://demo/\u001b[2J文件", edits: [{ old: payload, new: "新内容" }] } };
		const request = await requiredRequest(event);
		const output = "units" in request ? approvalText(request.detail.command) : JSON.stringify(targetApprovalDetails(request));
		expect(output).not.toMatch(/[\x1b\x07]/u);
		expect(output).not.toContain("injected-title");
		expect(output).not.toContain("injected-image");
		expect(output).toContain("审批内容中文保留");
	});

	it.each(["bash", "powershell"])("%s 的审批默认不展示由敏感环境展开的子脚本", async (shell) => {
		const command = shell === "bash" ? 'bash -c "$SCRIPT_TOKEN"' : 'Invoke-Expression $env:SCRIPT_TOKEN';
		const script = "echo demo-only";
		const call = { cwd: dir, command, env: { SCRIPT_TOKEN: script } };
		const request = shell === "bash" ? await buildBashApprovalRequest(command, call, { runtime: localApprovalPaths }) : await buildPowerShellApprovalRequest(command, call, localApprovalPaths);
		const unit = request.units.find(({ target }) => target.value === script);
		if (!unit) throw new Error("缺少子脚本单元");
		expect(approvalTarget(request, unit)).not.toContain(script);
	});

	it.each([
		bash('git push "$DEPLOY_TOKEN" main'), webfetch("http://127.0.0.1/report?token=sample"),
	])("敏感调用只等待人工批准，不读取历史或请求审批模型：$toolName", async event => {
		process.env.DEPLOY_TOKEN = "fixture-value";
		await writeFile(configFile("shell-tools"), JSON.stringify({ environment: { inherit: true, remove_name_regex: ["^(?!DEPLOY_TOKEN$).+"] } }));
		await writeFile(configFile("approval-gate"), JSON.stringify({ ai_review: { enabled: true, model: "local/review" }, tools: { webfetch: { default_action: "ask" } } }));
		const context = { ...ctx(fakeUi([])), modelRegistry: { getAll: vi.fn(() => []), streamSimple: vi.fn() } };
		const approval = vi.fn<ApprovalPresenter>(async () => ({ kind: "approved" }));
		const branch = vi.spyOn(context.sessionManager, "getBranch");
		expect(await setupGate([], approval).gate.beforeCall(event, gateContext(context))).toBeUndefined();
		expect(approval.mock.calls[0]?.[3].review).toBe("unavailable");
		expect(branch).not.toHaveBeenCalled();
		expect(context.modelRegistry.getAll).not.toHaveBeenCalled();
	});
});

type DialogToolCall = Extract<ApprovalToolCall, { toolName: "bash" | "write" | "edit" }>;

async function requiredRequest(event: DialogToolCall): Promise<ApprovalRequest> {
	if (event.toolName === "bash") return buildBashApprovalRequest(event.input.command, { cwd: dir, command: event.input.command, env: {} }, { runtime: localApprovalPaths });
	return buildFileApprovalRequest(event, dir, localApprovalPaths);
}

function systemPath(...segments: string[]): string {
	return path.join(path.parse(dir).root, ...segments);
}

function handle(event: ToolCallEvent, context: TestContext): Promise<ToolCallEventResult | void> {
	return captureGate()(event, context);
}

function gateContext(ctx: TestContext): GateContext {
	return { model: undefined, thinkingLevel: "off", signal: undefined, isProjectTrusted: () => true,
		modelRegistry: { getAll: () => [], streamSimple: () => { throw new Error("未配置模型"); } },
		...ctx, sessionManager: { getBranch: () => ctx.sessionManager.getBranch(), getSessionId: () => ctx.sessionManager.getSessionId(), getSessionFile: () => ctx.sessionManager.getSessionFile(), buildSessionProjection: () => SessionManager.inMemory().buildSessionProjection() } };
}

function setupGate(emitted: Array<{ channel: string; data: unknown }> = [], approval?: ApprovalPresenter, store = new SessionApprovalStore()) {
	const tools = localSession().openTools(dir);
	const { registered, add } = captureTools();
	bindShellTools(add, tools.shell);
	const events = createSessionEvents();
	events.on(APPROVAL_STATUS_CHANNEL, data => emitted.push({ channel: APPROVAL_STATUS_CHANNEL, data }));
	const gate = createApprovalGate({ events, appendEntry() {}, appendUsage() {} }, tools, {
		store, approval,
	});
	return { gate, registered };
}

function captureGate(emitted?: Array<{ channel: string; data: unknown }>) {
	const store = new SessionApprovalStore();
	return (event: ToolCallEvent, ctx: TestContext) => setupGate(emitted, ctx.ui.approval, store).gate.beforeCall(event, gateContext(ctx));
}

function fakeUi(choices: string[], instruction?: string, onSelect?: () => void) {
	const selectOptions: string[][] = [];
	const approval: ApprovalPresenter = async (_request, _decision, options) => {
		selectOptions.push([...options]);
		onSelect?.();
		const choice = choices.shift();
		return choice === "Deny with instruction" ? { kind: "denied", instruction } : answerForChoice(choice);
	};
	return {
		approval, selectOptions, get selectCalls() { return selectOptions.length; },
		async select() { return undefined; }, async input() { return undefined; }, notify() {},
	};
}

type FakeUi = ReturnType<typeof fakeUi>;
type TestContext = Pick<GateContext, "cwd" | "hasUI"> & { ui: FakeUi; sessionManager: Pick<GateContext["sessionManager"], "getSessionId" | "getSessionFile" | "getBranch"> };

function ctx(ui: FakeUi, interactive = true): TestContext {
	return { cwd: dir, hasUI: interactive, ui, sessionManager: { getSessionId: () => "approval", getSessionFile: () => undefined, getBranch: () => [] } };
}

function bash(command: string) {
	return { type: "tool_call", toolName: "bash", toolCallId: `bash-${command}`, input: { command } } satisfies DialogToolCall;
}

function write(filePath: string): ToolCallEvent {
	return { type: "tool_call", toolName: "write", toolCallId: `write-${filePath}`, input: { path: filePath, content: "x" } };
}

function edit(filePath: string): ToolCallEvent {
	return { type: "tool_call", toolName: "edit", toolCallId: `edit-${filePath}`, input: { path: filePath, edits: [{ old: "a", new: "b" }] } };
}

function webfetch(url: string): ToolCallEvent {
	return { type: "tool_call", toolName: "webfetch", toolCallId: `webfetch-${url}`, input: { url } };
}
