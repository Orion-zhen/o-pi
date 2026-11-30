import "../approval/fixture.ts";
import { mkdir, writeFile } from "node:fs/promises";
import type { LookupAddress } from "node:dns";
import dns from "node:dns/promises";
import { visibleWidth } from "@earendil-works/pi-tui";
import path from "node:path";
import { SessionManager, type ExtensionAPI, type ExtensionContext, type Theme, type ToolCallEvent, type ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { presentation } from "../../../src/tui/extensions.ts";
import { localSession } from "../../../src/harness/extensions/session.ts";
import { registerWorkspaceTools } from "../../../src/harness/extensions/workspace-tools.ts";
import { loadedSkill } from "../shell-tools/fixture.ts";
import approvalGate from "../../../src/harness/extensions/approval-gate.ts";
import { localApprovalPaths } from "../../helpers/approval-paths.ts";
import { APPROVAL_STATUS_CHANNEL } from "../../../src/harness/approval/events.ts";
import { formatApprovalPrompt } from "../../../src/harness/approval/presentation.ts";
import { buildBashApprovalRequest } from "../../../src/harness/approval/request/bash/parse.ts";
import { buildPowerShellApprovalRequest } from "../../../src/harness/approval/request/powershell.ts";
import { buildFileApprovalRequest, type ApprovalToolCall } from "../../../src/harness/approval/pi/request.ts";
import type { ApprovalDialogOptions } from "../../../src/harness/approval/runtime/interaction.ts";
import type { ApprovalOptions } from "../../../src/harness/approval/dialog-types.ts";
import { ApprovalDialog, openApprovalDialog } from "../../../src/tui/views/approval/dialog.ts";
import type { ApprovalDecision, ApprovalRequest } from "../../../src/harness/approval/types.ts";
import { readPrivateNetworkGrant } from "../../../src/harness/web-tools/network/private-network-grant.ts";
import { registerExtension } from "../../helpers/extension.ts";
import { dialogUi } from "../../helpers/tui-dialog.ts";
import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";

let dir: string;
const temp = useTempDir("o-pi-approval-gate-");
preserveEnv("PI_WEB_TOOLS_CONFIG", "PI_APPROVAL_GATE_CONFIG", "PI_SHELL_TOOLS_CONFIG", "NODE_ENV", "OPI_REPORT", "CDPATH", "BASH_ENV", "DEPLOY_TOKEN");

beforeEach(async () => {
	process.env.NODE_ENV = "production";
	dir = temp.path;
	process.env.PI_WEB_TOOLS_CONFIG = path.join(dir, "web-tools.jsonc");
	process.env.PI_APPROVAL_GATE_CONFIG = path.join(dir, "approval.jsonc");
	process.env.PI_SHELL_TOOLS_CONFIG = path.join(dir, "shell.jsonc");
	await writeFile(process.env.PI_SHELL_TOOLS_CONFIG, JSON.stringify({ environment: { inherit: true, remove_name_regex: ["^(?!(PATH|HOME|TEMP|TMP|SystemRoot|USERPROFILE|OPI_REPORT|BASH_ENV|CDPATH)$).+"] } }));
	await writeFile(process.env.PI_WEB_TOOLS_CONFIG, JSON.stringify({ network: { proxy: { enabled: false }, fake_ip_ranges: [] } }));
});

describe("approval gate", () => {
	it("审批和执行复用过滤后的环境，授权期间宿主变化不影响本次调用", async () => {
		process.env.OPI_REPORT = "approved";
		delete process.env.BASH_ENV;
		await writeFile(path.join(dir, "approval.jsonc"), '{"tools":{"shell":{"default_action":"ask"}}}');
		await mkdir(path.join(dir, "build"));
		const event = { type: "tool_call", toolName: "bash", toolCallId: "env-snapshot",
			input: { command: 'printf "%s/%s" "$OPI_REPORT" "${PWD##*/}"', workdir: "build" },
		} as const;
		const ui = fakeUi(["Allow once"], undefined, () => { process.env.OPI_REPORT = "changed"; });
		const select = vi.spyOn(ui, "select");
		const context = ctx(ui);
		const { handlers, registered } = registerExtension(pi => registerWorkspaceTools(pi, localSession().bind(pi), undefined, presentation.approvalGate));
		expect(await handlers.get("tool_call")?.(event, context)).toBeUndefined();
		expect(select.mock.calls[0]?.[0]).toContain('OPI_REPORT="approved"');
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
		const config = path.join(dir, "approval.jsonc"), invalid = "git diff -- src/{index,main}.ts";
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
		await writeFile(path.join(dir, "approval.jsonc"), JSON.stringify({ tools: { shell: { facts: { pipeline: {
			action: "deny", reason: "blocked pipeline", commands: { pair: { shell: "powershell", pipeline: [["Get-Item"], ["Out-String"]] } },
		} } } } }));
		const ui = fakeUi(["Allow for session", "Deny"]), context = ctx(ui), handler = captureExtensionHandler();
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
		const { handlers, registered } = registerExtension(pi => registerWorkspaceTools(pi, localSession().bind(pi), undefined, presentation.approvalGate));
		expect(await handlers.get("tool_call")?.(event, context)).toBeUndefined();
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
		await writeFile(path.join(dir, "approval.jsonc"), JSON.stringify({ tools: { shell: { facts: { private: {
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
		await writeFile(path.join(dir, "approval.jsonc"), JSON.stringify({ tools: { shell: { facts: { report: {
			action: "deny", reason: "保留原始报告", path_globs: [pattern],
		} } } } }));
		const context = ctx(fakeUi([]));
		context.sessionManager.getBranch = () => loadedSkill(root);
		const event = { type: "tool_call", toolName: "powershell", toolCallId: "skill-log", input: { command: "if ($env:PI_SESSION_ID) { Write-Output $env:PI_SESSION_ID >>'skill://demo/report log.txt' }" } } as const;
		expect(await handle(event, context)).toEqual({ block: true, reason: 'Blocked by Approval Gate rule "report": 保留原始报告' });
	});

	it("环境过滤后缺失的普通变量按未设置解析，approval-check 与工具决策一致", async () => {
		process.env.OPI_REPORT = "host-report";
		process.env.PI_SHELL_TOOLS_CONFIG = path.join(dir, "bash.jsonc");
		await writeFile(process.env.PI_SHELL_TOOLS_CONFIG, '{"environment":{"inherit":false}}');
		await writeFile(path.join(dir, "approval.jsonc"), JSON.stringify({ tools: { shell: { facts: { fallback: {
			action: "deny", reason: "protected", path_globs: [`${dir.replaceAll("\\", "/")}/fallback`],
		} } } } }));
		const command = 'echo >"${OPI_REPORT:-fallback}"';
		const context = ctx(fakeUi([]));
		expect(await handle(bash(command), context)).toMatchObject({ block: true, reason: expect.stringContaining("fallback") });
		const check = registerExtension(approvalGateExtension).commands.get("approval-check");
		const notify = vi.spyOn(context.ui, "notify");
		if (!check) throw new Error("missing approval-check");
		await check(command, context);
		expect(notify).toHaveBeenCalledWith(expect.stringContaining("Decision: deny"), "warning");
		expect(notify).toHaveBeenCalledWith(expect.stringContaining("fallback <- path_globs"), "warning");
	});

	it("不受管理的工具不加载审批配置", async () => {
		await writeFile(path.join(dir, "approval.jsonc"), "{ invalid");
		const handler = captureExtensionHandler();
		expect(await handler({ type: "tool_call", toolCallId: "read", toolName: "read", input: { path: "file" } }, ctx(fakeUi([]))))
			.toBeUndefined();
		await expect(handler(bash("echo hello"), ctx(fakeUi([])))).rejects.toThrow();
	});

	it("禁用审批在请求解析和 DNS 检查前返回", async () => {
		const lookup = vi.spyOn(dns, "lookup").mockRejectedValue(new Error("unexpected DNS"));
		try {
			await writeFile(path.join(dir, "approval.jsonc"), '{ "enabled": false }');
			const handler = captureExtensionHandler();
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
		const handler = captureExtensionHandler(emitted);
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
		await writeFile(path.join(dir, "approval.jsonc"), JSON.stringify({ tools: { shell: { facts: {
			release: { reason: "请确认远端仓库和分支。" },
		} } } }));
		const ui = fakeUi(["Allow once"]);
		const select = vi.spyOn(ui, "select");
		// 临时目录内的 git clean 可豁免；此处验证普通工作区的复合审批。
		expect(await handle(bash("git push origin main && git clean -fd"), { ...ctx(ui), cwd: systemPath("workspace") })).toBeUndefined();
		expect(select).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Reason: 请确认远端仓库和分支。"), expect.any(Array), expect.objectContaining({ blockedKind: "permission" }));
		expect(select.mock.calls[0]?.[0]).toContain("Reason: 确认清理范围");
	});

	it("会话只放行同一目录内已批准的子命令", async () => {
		const ui = fakeUi(["Allow for session", "Deny", "Deny"]);
		const handler = captureExtensionHandler();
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
		const handler = captureExtensionHandler();
		const ui = fakeUi(["Allow for session", "Deny"]);
		const context = ctx(ui);
		expect(await handler(bash("git push origin main"), context)).toBeUndefined();
		process.env.BASH_ENV = path.join(dir, "init.sh");
		expect(await handler(bash("git push origin main"), context)).toMatchObject({ block: true });
		expect(ui.selectCalls).toBe(2);
	});

	it("TUI 模式使用自定义面板而非 RPC 选择框", async () => {
		const ui = { ...fakeUi([]), custom: vi.fn(async () => "Allow once") };
		expect(await handle(bash("git push origin main"), { ...ctx(ui), mode: "tui" })).toBeUndefined();
		expect(ui.custom).toHaveBeenCalledTimes(1);
		expect(ui.selectCalls).toBe(0);
	});

	it.skipIf(process.platform !== "darwin" && process.platform !== "linux")("TUI 对静态 sudo 只提供单次授权，批准时尚不索密", async () => {
		process.env.PI_SHELL_TOOLS_CONFIG = path.join(dir, "bash.jsonc");
		await writeFile(process.env.PI_SHELL_TOOLS_CONFIG, '{"environment":{"inherit":false}}');
		const panels: string[] = [];
		const ui = { ...fakeUi([]), ...dialogUi((dialog) => {
			const panel = dialog.render(80).join("\n");
			expect(panel).toContain("Allow once");
			expect(panel).not.toContain("Allow for session");
			panels.push(panel);
			dialog.handleInput?.("\r");
		}) };
		expect(await handle(bash("sudo id"), { ...ctx(ui), mode: "tui" })).toBeUndefined();
		expect(panels).toHaveLength(1);
	});

	it("有待审批单元不能精确记忆时仅允许单次放行", async () => {
		const handler = captureExtensionHandler();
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
		await writeFile(path.join(dir, "approval.jsonc"), JSON.stringify(config));
		const event = webfetch("https://8.8.8.8/docs");
		const ui = fakeUi(["Allow once"]);
		expect((await handle(event, ctx(ui)))?.block === true).toBe(blocked);
		expect(ui.selectCalls).toBe(prompts);
		expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
	});

	it("同一会话的文件授权只匹配原工具和路径；新拒绝规则立即生效", async () => {
		const file = systemPath("project", "app.conf");
		const config = path.join(dir, "approval.jsonc");
		await writeFile(config, JSON.stringify({ tools: { write: { default_action: "ask" }, edit: { default_action: "ask" } } }));
		const handler = captureExtensionHandler();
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
		await writeFile(path.join(dir, "approval.jsonc"), JSON.stringify({ tools: {
			write: { facts: { "skill-modification": { path_globs, action: "ask", reason: "Review changes to agent skills." } } },
			edit: { facts: { "skill-modification": { path_globs, action: "deny", reason: "locked" } } },
		} }));
		const handler = captureExtensionHandler();
		const ui = fakeUi(["Allow once"]);
		const sessionManager = SessionManager.inMemory(dir);
		for (const entry of loadedSkill(dir)) if (entry.type === "custom") sessionManager.appendCustomEntry(entry.customType, entry.data);
		const context = { ...ctx(ui), sessionManager };
		expect(await handler(write("skill://demo/SKILL.md"), context)).toBeUndefined();
		expect(await handler(edit("skill://demo/SKILL.md"), context)).toMatchObject({ block: true, reason: expect.stringContaining("locked") });
		expect(ui.selectCalls).toBe(1);
	});

	it("仅拒绝公网的规则不影响私网审批", async () => {
		await writeFile(path.join(dir, "approval.jsonc"), JSON.stringify({ tools: { webfetch: { facts: {
			"no-public": { action: "deny", network_scope: "public", reason: "intranet only" },
		} } } }));
		const handler = captureExtensionHandler();
		const ui = fakeUi(["Allow once"]);
		expect(await handler(webfetch("https://8.8.8.8/docs"), ctx(ui))).toMatchObject({ block: true, reason: expect.stringContaining("no-public") });
		const event = webfetch("http://10.0.0.1/docs");
		expect(await handler(event, ctx(ui))).toBeUndefined();
		expect(ui.selectCalls).toBe(1);
		expect(readPrivateNetworkGrant(event.input)).toBeDefined();
	});

	it("同一 origin 的公网会话放行不覆盖新的私网审批", async () => {
		await writeFile(path.join(dir, "approval.jsonc"), '{"tools":{"webfetch":{"default_action":"ask"}}}');
		const resolver: { lookup(host: string, options: { all: true }): Promise<LookupAddress[]> } = dns;
		const lookup = vi.spyOn(resolver, "lookup");
		try {
			lookup.mockResolvedValueOnce([{ address: "8.8.8.8", family: 4 }]).mockResolvedValueOnce([{ address: "10.0.0.1", family: 4 }]);
			const handler = captureExtensionHandler();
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
		const handler = captureExtensionHandler();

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
		await writeFile(path.join(dir, "approval.jsonc"), JSON.stringify({ tools: { webfetch: { facts: {
			"no-loopback": { network_scope: "loopback", action: "deny", reason: "Local services are private." },
		} } } }));
		const event = webfetch("http://[::1]/");
		expect(await handle(event, ctx(fakeUi([])))).toMatchObject({ block: true, reason: 'Blocked by Approval Gate rule "no-loopback": Local services are private.' });
		expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
	});

	it("通过代理访问回环仍按私网询问", async () => {
		await writeFile(path.join(dir, "web-tools.jsonc"), JSON.stringify({ network: { proxy: { enabled: true, http_proxy: "http://proxy.test" } } }));
		const event = webfetch("http://127.0.0.2/");
		const ui = fakeUi(["Allow once"]);
		expect(await handle(event, ctx(ui))).toBeUndefined();
		expect(ui.selectCalls).toBe(1);
		expect(readPrivateNetworkGrant(event.input)?.scope).toBe("private");
	});

	it("webfetch 私网 origin 可按会话记忆并为每次调用重新签发授权", async () => {
		const ui = fakeUi(["Allow for session", "Deny"]);
		const handler = captureExtensionHandler();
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
		const configPath = path.join(dir, "approval.jsonc");
		await writeFile(configPath, '{ "ui": { "non_interactive": "allow" } }');
		process.env.PI_APPROVAL_GATE_CONFIG = configPath;
		const handler = captureExtensionHandler();
		const event = webfetch("http://10.0.0.1/private");

		expect(await handler(event, ctx(fakeUi([]), false))).toBeUndefined();
		expect(readPrivateNetworkGrant(event.input)).toBeDefined();
	});

	it("组合拒绝时不询问，只返回规则 ID 和配置原因", async () => {
		const reason = "项目配置不得对外传输。";
		await writeFile(path.join(dir, "approval.jsonc"), JSON.stringify({ tools: { shell: {
			facts: { settings: { commands: { read: { command: ["cat"], arg_globs: ["**/.env.local"] } } } },
			combinations: { publish: { all: ["settings", "release"], action: "deny", reason } },
		} } }));
		const ui = fakeUi([]);
		const result = await handle(bash("cat project/.env.local; git push origin private-branch"), ctx(ui));
		expect(result).toEqual({ block: true, reason: `Blocked by Approval Gate rule "publish": ${reason}` });
		expect(ui.selectCalls).toBe(0);
	});

	it("超长命令使用受限内容视口且审批操作始终可用", async () => {
		const command = [...Array.from({ length: 80 }, (_, index) => `echo line-${index}`), "echo TAIL_PAYLOAD"].join("\n");
		const done = vi.fn();
		const dialog = await createDialog(bash(command), 18, done);

		const initial = dialog.render(72);
		expect(initial.length).toBeLessThanOrEqual(Math.floor(18 * 0.9));
		expect(initial.join("\n")).not.toContain("TAIL_PAYLOAD");

		dialog.handleInput("\u001b[F");
		const scrolled = dialog.render(72);
		expect(scrolled.join("\n")).toContain("TAIL_PAYLOAD");
		expect(scrolled).toHaveLength(initial.length);

		for (let index = 0; index < APPROVAL_OPTIONS.length - 1; index += 1) dialog.handleInput("\u001b[B");
		dialog.handleInput("\r");
		expect(done).toHaveBeenCalledExactlyOnceWith("Deny with instruction");
		dialog.dispose();
	});

	it("审批面板保留 edit 的实际修改内容", async () => {
		const dialog = await createDialog({
			type: "tool_call",
			toolName: "edit",
			toolCallId: "edit-preview",
			input: { path: systemPath("etc", "service.conf"), edits: [{ old: "port=80", new: "port=8443", replace_all: true }] },
		}, 30);
		const rendered = dialog.render(72).join("\n");
		expect(rendered).toContain("port=80");
		expect(rendered).toContain("port=8443");
		dialog.dispose();
	});

	it.each(["bash", "write", "edit"] as const)("%s 的 TUI 和 RPC 内容移除控制序列并保留 Unicode", async (tool) => {
		const payload = "审批内容\u001b[2J中文\u001b]0;injected-title\u0007\u001b_Ginjected-image\u001b\\\u001b]0;first\u001b\\保留\u001b]0;second\u001b\\";
		const event = tool === "bash" ? bash(`echo '${payload}'`)
			: tool === "write" ? { type: "tool_call" as const, toolName: tool, toolCallId: "write-preview", input: { path: "skill://demo/\u001b[2J文件", content: payload } }
				: { type: "tool_call" as const, toolName: tool, toolCallId: "edit-preview", input: { path: "skill://demo/\u001b[2J文件", edits: [{ old: payload, new: "新内容" }] } };
		const request = await requiredRequest(event);
		request.cwd += "\u001b[2J";
		const unit = "units" in request ? request.units[0] : request.unit;
		if (unit === undefined) throw new Error("missing unit");
		const decision: Extract<ApprovalDecision, { kind: "ask" }> = {
			kind: "ask", reason: "原因\u001b[2J", items: [{ unit, reason: "原因\u001b[2J" }],
		};
		const snapshot = structuredClone(request);
		const dialog = new ApprovalDialog(request, decision, APPROVAL_OPTIONS, plainTheme, () => 80, () => {}, () => {});
		try {
			for (const output of [formatApprovalPrompt(request, decision), dialog.render(120).join("\n")]) {
				expect(output).not.toMatch(/[\u001b\u0007]/u);
				expect(output).not.toContain("injected-title");
				expect(output).not.toContain("injected-image");
				expect(output).toContain("审批内容中文保留");
				expect(output).toContain("Reason: 原因");
			}
			expect(request).toEqual(snapshot);
		} finally {
			dialog.dispose();
		}
	});

	it.each(["bash", "powershell"])("%s 的 TUI 和 RPC 默认不展示由敏感环境展开的子脚本", async (shell) => {
		const command = shell === "bash" ? 'bash -c "$SCRIPT_TOKEN"' : 'Invoke-Expression $env:SCRIPT_TOKEN';
		const script = "echo demo-only";
		const call = { cwd: dir, command, env: { SCRIPT_TOKEN: script } };
		const request = shell === "bash" ? await buildBashApprovalRequest(command, call, { runtime: localApprovalPaths }) : await buildPowerShellApprovalRequest(command, call, localApprovalPaths);
		const unit = request.units.find(({ target }) => target.value === script);
		if (!unit) throw new Error("缺少子脚本单元");
		const ask: Extract<ApprovalDecision, { kind: "ask" }> = { kind: "ask", reason: "script", items: [{ unit, reason: "script" }] };
		const dialog = new ApprovalDialog(request, ask, APPROVAL_OPTIONS, plainTheme, () => 80, () => {}, () => {});
		try {
			expect(formatApprovalPrompt(request, ask)).not.toContain(script);
			expect(dialog.render(120).join("\n")).not.toContain(script);
			dialog.handleInput("e");
			expect(dialog.render(120).join("\n")).toContain(script);
		} finally { dialog.dispose(); }
	});

	it.each([[0, 1], [1, 1], [4, 7], [20, 18], [80, 24]] as const)("审批面板不超过终端宽高: %s x %s", async (width, rows) => {
		const dialog = await createDialog(bash("git push origin main"), rows);
		try {
			const lines = dialog.render(width);
			expect(lines.length).toBeLessThanOrEqual(Math.max(1, Math.floor(rows * 0.9)));
			expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
		} finally {
			dialog.dispose();
		}
	});

	it("RPC 的 sudo 仍可通过普通审批获得会话授权", async () => {
		process.env.PI_SHELL_TOOLS_CONFIG = path.join(dir, "bash.jsonc");
		await writeFile(process.env.PI_SHELL_TOOLS_CONFIG, '{"environment":{"inherit":false}}');
		const ui = fakeUi(["Allow for session"]);
		const context = ctx(ui);
		const event = bash("sudo id");
		const handler = captureExtensionHandler();
		expect(await handler(event, context)).toBeUndefined();
		expect(ui.selectOptions[0]).toContain("Allow for session");
		expect(await handler(bash("sudo id"), context)).toBeUndefined();
		expect(ui.selectCalls).toBe(1);
	});

	it.each([
		bash('git push "$DEPLOY_TOKEN" main'), webfetch("http://127.0.0.1/report?token=sample"),
	])("敏感调用只等待人工批准，不读取历史或请求审批模型：$toolName", async event => {
		process.env.DEPLOY_TOKEN = "fixture-value";
		process.env.PI_SHELL_TOOLS_CONFIG = path.join(dir, "shell.jsonc");
		await writeFile(process.env.PI_SHELL_TOOLS_CONFIG, JSON.stringify({ environment: { inherit: true, remove_name_regex: ["^(?!DEPLOY_TOKEN$).+"] } }));
		await writeFile(path.join(dir, "approval.jsonc"), JSON.stringify({ ai_review: { enabled: true, model: "local/review" }, tools: { webfetch: { default_action: "ask" } } }));
		const panels: string[] = [];
		const ui = { ...fakeUi([]), ...dialogUi(dialog => {
			panels.push(dialog.render(80).join("\n"));
			dialog.handleInput?.("\r");
		}) };
		const context = { ...ctx(ui), mode: "tui" as const, modelRegistry: { getAll: vi.fn(() => []) } };
		const branch = vi.spyOn(context.sessionManager, "getBranch");
		expect(await handle(event, context)).toBeUndefined();
		expect(panels).toEqual([expect.stringContaining("AI: unavailable")]);
		expect(branch).not.toHaveBeenCalled();
		expect(context.modelRegistry.getAll).not.toHaveBeenCalled();
	});

	it("TUI 打开前已取消时直接拒绝，不创建弹窗或运行评审", async () => {
		const request = buildFileApprovalRequest({ type: "tool_call", toolName: "write", toolCallId: "write", input: { path: "notes", content: "test" } }, dir, localApprovalPaths);
		const ui = { ...dialogUi(() => {}), input: vi.fn() };
		const custom = vi.spyOn(ui, "custom");
		const run = vi.fn();
		await expect(openApprovalDialog(ui, request, { kind: "ask", reason: "write", items: [{ unit: request.unit, reason: "write" }] },
			APPROVAL_OPTIONS, { signal: AbortSignal.abort(), review: { delay: 0, run } })).resolves.toEqual({ kind: "denied" });
		expect(custom).not.toHaveBeenCalled();
		expect(run).not.toHaveBeenCalled();
	});

	it("TUI 仅展示 AI 建议时标记选项，保留原超时", async () => {
		vi.useFakeTimers();
		const done = vi.fn();
		const dialog = await createDialog(bash("git push origin main"), 30, done,
			{ timeout: 1000, review: { delay: 0, run: async () => ({ decision: "allow", reason: "已授权" }) } });
		try {
			await vi.advanceTimersByTimeAsync(999);
			expect(dialog.render(100).join("\n")).toContain("[AI] Allow once");
			expect(done).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(done).toHaveBeenCalledWith(undefined);
		} finally { dialog.dispose(); vi.useRealTimers(); }
	});

	it.skipIf(process.platform !== "darwin" && process.platform !== "linux")("TUI 自动允许 sudo 时不启用人工密码输入", async () => {
		const command = "sudo id";
		const request = await buildBashApprovalRequest(command, { command, cwd: dir, env: {} }, { runtime: localApprovalPaths, askpass: true });
		const [unit] = request.units;
		if (!unit) throw new Error("missing unit");
		vi.useFakeTimers();
		try {
			const pending = openApprovalDialog({ ...dialogUi(() => {}), input: vi.fn() }, request,
				{ kind: "ask", reason: "sudo", items: [{ unit, reason: "sudo" }] }, ["Allow once", "Deny", "Deny with instruction"],
				{ review: { delay: 1000, run: async () => ({ decision: "allow", reason: "已授权" }) } }, "sudo-call");
			await vi.advanceTimersByTimeAsync(1000);
			await expect(pending).resolves.toEqual({ kind: "approved" });
		} finally { vi.useRealTimers(); }
	});

	it("审批面板超时后关闭并清理计时器", async () => {
		vi.useFakeTimers();
		try {
			const done = vi.fn();
			const dialog = await createDialog(bash("git push origin main"), 24, done, { timeout: 1000 });
			vi.advanceTimersByTime(1000);
			expect(done).toHaveBeenCalledExactlyOnceWith(undefined);
			dialog.dispose();
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});
});

const APPROVAL_OPTIONS = ["Allow once", "Allow for session", "Deny", "Deny with instruction"] as const satisfies ApprovalOptions;

const plainTheme = {
	fg: (_color, text) => text,
	bg: (_color, text) => text,
	bold: (text) => text,
} satisfies Pick<Theme, "fg" | "bg" | "bold">;

type DialogToolCall = Extract<ApprovalToolCall, { toolName: "bash" | "write" | "edit" }>;

async function createDialog(
	event: DialogToolCall,
	rows: number,
	done: (result: unknown) => void = () => {},
	opts?: ApprovalDialogOptions,
): Promise<ApprovalDialog> {
	const request = await requiredRequest(event);
	const unit = "units" in request ? request.units[0] : request.unit;
	if (unit === undefined) throw new Error("approval request has no units");
	const decision: Extract<ApprovalDecision, { kind: "ask" }> = {
		kind: "ask",
		reason: "test approval",
		items: [{ unit, reason: "test approval" }],
	};
	return new ApprovalDialog(request, decision, APPROVAL_OPTIONS, plainTheme, () => rows, () => {}, done, opts);
}

async function requiredRequest(event: DialogToolCall): Promise<ApprovalRequest> {
	if (event.toolName === "bash") return buildBashApprovalRequest(event.input.command, { cwd: dir, command: event.input.command, env: {} }, { runtime: localApprovalPaths });
	return buildFileApprovalRequest(event, dir, localApprovalPaths);
}

function systemPath(...segments: string[]): string {
	return path.join(path.parse(dir).root, ...segments);
}

function handle(event: ToolCallEvent, context: TestContext): Promise<ToolCallEventResult | void> {
	return captureExtensionHandler()(event, context);
}

function approvalGateExtension(pi: ExtensionAPI) {
	approvalGate(pi, localSession().bind(pi), presentation.approvalGate);
}

function captureExtensionHandler(
	emitted: Array<{ channel: string; data: unknown }> = [],
): (event: ToolCallEvent, ctx: TestContext) => Promise<ToolCallEventResult | void> {
	const { handlers } = registerExtension(approvalGateExtension, {
		events: {
			emit(channel: string, data: unknown) { emitted.push({ channel, data }); },
			on() { return () => {}; },
		},
	});
	const handler = handlers.get("tool_call");
	if (handler === undefined) throw new Error("tool_call handler not registered");
	return (event, context) => handler(event, context) as Promise<ToolCallEventResult | void>;
}

interface FakeUi {
	selectCalls: number;
	selectOptions: string[][];
	select(title: string, options: string[]): Promise<string | undefined>;
	input(): Promise<string | undefined>;
	notify(): void;
}

function fakeUi(choices: string[], instruction?: string, onSelect?: () => void): FakeUi {
	return {
		selectCalls: 0,
		selectOptions: [],
		async select(_title: string, options: string[]) {
			this.selectCalls += 1;
			this.selectOptions.push([...options]);
			onSelect?.();
			return choices.shift();
		},
		async input() {
			return instruction;
		},
		notify() {},
	};
}

type TestContext = Pick<ExtensionContext, "cwd" | "mode" | "hasUI"> & { ui: FakeUi; sessionManager: Pick<ExtensionContext["sessionManager"], "getSessionId" | "getSessionFile" | "getBranch"> };

function ctx(ui: FakeUi, interactive = true): TestContext {
	return { cwd: dir, mode: "rpc", hasUI: interactive, ui, sessionManager: { getSessionId: () => "approval", getSessionFile: () => undefined, getBranch: () => [] } };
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
