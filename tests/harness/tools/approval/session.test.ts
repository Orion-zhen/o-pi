import { shellRequest, useApprovalConfig } from "./policy-fixture.ts";
import { mkdir, writeFile } from "node:fs/promises";
import type { LookupAddress } from "node:dns";
import dns from "node:dns/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import type { GateContext } from "../../../../src/harness/session/tools/context.ts";
import type { ToolCallEvent } from "../../../../src/harness/session/events.ts";
import { localSession } from "../../../../src/harness/runtime/workspace-bindings/local.ts";
import { loadedSkill, registeredShellTool, registeredShellTools } from "../shell/fixture.ts";
import { createApprovalGate, type ApprovalPresenter } from "../../../../src/harness/tools/approval/session.ts";
import type { ApprovalStatusEvent } from "../../../../src/harness/tools/approval/events.ts";
import { approvalText, approvalTarget, targetApprovalDetails } from "../../../../src/harness/tools/approval/presentation.ts";
import type { ApprovalChoice } from "../../../../src/harness/tools/approval/review/dialog-types.ts";
import { answerForChoice } from "../../../../src/harness/tools/approval/runtime/interaction.ts";
import { SessionApprovalStore } from "../../../../src/harness/tools/approval/rules/store.ts";
import { readPrivateNetworkGrant } from "../../../../src/harness/tools/web/network/private-network-grant.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

let dir: string;
let sessionManager: SessionManager;
const temp = useTempDir("o-pi-approval-gate-");
const { configFile, writeGate, setTools, setShellFacts } = useApprovalConfig();
const ask = { default_action: "ask" };
const windows = it.runIf(process.platform === "win32");
preserveEnv("NODE_ENV", "OPI_REPORT", "CDPATH", "BASH_ENV", "DEPLOY_TOKEN");

beforeEach(async () => {
	process.env.NODE_ENV = "production";
	dir = temp.path;
	sessionManager = SessionManager.create(dir, dir);
	await writeFile(configFile("shell-tools"), JSON.stringify({ environment: { inherit: true, remove_name_regex: ["^(?!(PATH|HOME|TEMP|TMP|SystemRoot|USERPROFILE|OPI_REPORT|BASH_ENV|CDPATH)$).+"] } }));
	await writeFile(configFile("web-tools"), JSON.stringify({ network: { proxy: { enabled: false }, fake_ip_ranges: [] } }));
});
afterEach(() => { vi.restoreAllMocks(); });

function setupGate(choices: ApprovalChoice[] = [], onSelect?: () => void, instruction?: string) {
	const emitted: ApprovalStatusEvent[] = [];
	const approval = vi.fn<ApprovalPresenter>(async () => {
		onSelect?.();
		const choice = choices.shift();
		return choice === "Deny with instruction" ? { kind: "denied", instruction } : answerForChoice(choice);
	});
	const context: GateContext = {
		cwd: dir, sessionManager, model: undefined, thinkingLevel: "off", signal: undefined,
		isProjectTrusted: () => true,
		ui: { notify() {}, async select() { return undefined; }, async input() { return undefined; } },
		modelRegistry: { resolveModel: () => { throw new Error("未配置模型"); }, stream: vi.fn() },
	};
	const tools = localSession({ sharedLsp: true }).openTools();
	const registered = registeredShellTools(tools.shell);
	const gate = createApprovalGate({ onApproval: event => emitted.push(event), appendEntry() {}, appendUsage() {} },
		tools, { kind: "interactive", store: new SessionApprovalStore(), approval });
	return {
		approval, context, emitted,
		call: (event: ToolCallEvent, cwd?: string) => gate.beforeCall(event, cwd ? { ...context, cwd } : context),
		check: (command: string) => gate.command.handler(command, context),
		async execute(event: ToolCallEvent & { toolName: "bash" | "powershell" }) {
			const tool = registeredShellTool(event.toolName, registered);
			const result = await tool.execute(event.toolCallId, event.input, undefined, undefined, context);
			return result.content[0]?.text;
		},
	};
}

describe("approval gate", () => {
	it("审批和执行复用过滤后的环境，授权期间宿主变化不影响本次调用", async () => {
		process.env.OPI_REPORT = "approved";
		delete process.env.BASH_ENV;
		await setTools({ shell: ask });
		await mkdir(path.join(dir, "build"));
		const event = { type: "tool_call", toolName: "bash", toolCallId: "env-snapshot",
			input: { command: 'printf "%s/%s" "$OPI_REPORT" "${PWD##*/}"', workdir: "build" },
		} as const;
		const { call, execute, approval } = setupGate(["Allow once"], () => { process.env.OPI_REPORT = "changed"; });
		expect(await call(event)).toBeUndefined();
		expect(approval.mock.calls[0]?.[0].request.detail).toMatchObject({ environment: { OPI_REPORT: "approved" } });
		expect(JSON.stringify(event.input)).not.toContain("approved");
		const output = await execute(event);
		expect(output).toContain("approved/build");
		expect(output).not.toContain("changed");
	});

	windows("PowerShell 仅对整段无法执行的差异查询跳过询问，显式拒绝仍生效", async () => {
		const { call, approval } = setupGate(["Deny"]);
		const invalid = "git diff -- src/{index,main}.ts";
		await setTools({ shell: ask });
		expect(await call(powershell(invalid))).toBeUndefined();
		expect(approval).toHaveBeenCalledTimes(0);
		expect(await call(powershell("git diff -- 'src/{index,main}.ts'"))).toMatchObject({ block: true });
		expect(approval).toHaveBeenCalledTimes(1);
		await setShellFacts({ blocked: { match_all: true, action: "deny", reason: "禁用 Shell" } });
		expect(await call(powershell(invalid))).toMatchObject({ block: true, reason: expect.stringContaining("禁用 Shell") });
	});

	windows("PowerShell 静态管道匹配独立规则，动态命令不复用会话授权", async () => {
		await setShellFacts({ pipeline: {
			action: "deny", reason: "blocked pipeline", commands: { pair: { shell: "powershell", pipeline: [["Get-Item"], ["Out-String"]] } },
		} });
		const { call, approval } = setupGate(["Allow for session", "Deny"]);
		for (const command of ["GET-item a | Out-String", "function Report { Get-Item a | Out-String }; if ($run) { Report }"]) {
			expect(await call(powershell(command))).toMatchObject({ block: true, reason: expect.stringContaining("blocked pipeline") });
		}
		for (const command of ["git push", "git push", "Write-Output $env:OPI_REPORT"]) {
			expect(await call(powershell(command))).toBeUndefined();
		}
		expect(approval).toHaveBeenCalledTimes(1);
		expect(await call(powershell("& $env:OPI_REPORT"))).toMatchObject({ block: true });
		expect(approval.mock.calls.at(-1)?.[0].options).not.toContain("Allow for session");
		expect(approval).toHaveBeenCalledTimes(2);
	});

	windows("PowerShell 交付执行时复用已批准的环境和工作目录", async () => {
		process.env.OPI_REPORT = "before";
		await mkdir(path.join(dir, "sub"));
		const { call, execute } = setupGate(["Allow once"], () => { process.env.OPI_REPORT = "after"; });
		const event = { type: "tool_call", toolName: "powershell", toolCallId: "snapshot", input: { command: "(Get-Location).Path; $env:OPI_REPORT", workdir: "sub" } } as const;
		expect(await call(event)).toBeUndefined();
		const output = await execute(event);
		expect(output).toContain(path.join(dir, "sub"));
		expect(output).toContain("before");
		expect(output).not.toContain("after");
	});

	windows.each(["skill://demo/notes.txt", "**/private-docs/notes.txt"])("审批可按技能逻辑地址或实际文件拦截 PowerShell 读取：%s", async (pattern) => {
		await loadSkillFile("private-docs", "notes.txt", "private");
		await setShellFacts({ private: {
			action: "deny", reason: "禁止读取私有笔记", commands: { read: { command: ["Get-Content"], arg_globs: [pattern] } },
		} });
		const event = powershell("Get-Content 'skill://demo/notes.txt'", "skill-read");
		expect(await setupGate().call(event)).toEqual({ block: true, reason: 'Blocked by Approval Gate rule "private": 禁止读取私有笔记' });
	});

	windows.each(["skill://demo/report log.txt", "**/skill root/report log.txt"])("嵌套重定向按逻辑或实际目标审批：%s", async (pattern) => {
		await loadSkillFile("skill root", "report log.txt", "before");
		await setShellFacts({ report: { action: "deny", reason: "保留原始报告", path_globs: [pattern] } });
		const event = powershell("if ($env:PI_SESSION_ID) { Write-Output $env:PI_SESSION_ID >>'skill://demo/report log.txt' }", "skill-log");
		expect(await setupGate().call(event)).toEqual({ block: true, reason: 'Blocked by Approval Gate rule "report": 保留原始报告' });
	});

	it("环境过滤后缺失的普通变量按未设置解析，approval-check 与工具决策一致", async () => {
		process.env.OPI_REPORT = "host-report";
		await writeFile(configFile("shell-tools"), '{"environment":{"inherit":false}}');
		await setShellFacts({ fallback: {
			action: "deny", reason: "protected", path_globs: [`${dir.replaceAll("\\", "/")}/fallback`],
		} });
		const command = 'echo >"${OPI_REPORT:-fallback}"';
		const { call, check, context } = setupGate();
		expect(await call(bash(command))).toMatchObject({ block: true, reason: expect.stringContaining("fallback") });
		const notify = vi.spyOn(context.ui, "notify");
		await check(command);
		expect(notify).toHaveBeenCalledWith(expect.stringContaining("Decision: deny"), "warning");
		expect(notify).toHaveBeenCalledWith(expect.stringContaining("fallback <- path_globs"), "warning");
	});

	it("不受管理的工具不加载审批配置", async () => {
		await writeFile(configFile("approval-gate"), "{ invalid");
		const { call } = setupGate();
		expect(await call({ type: "tool_call", toolCallId: "read", toolName: "read", input: { path: "file" } })).toBeUndefined();
		await expect(call(bash("echo hello"))).rejects.toThrow();
	});

	it("禁用审批在请求解析和 DNS 检查前返回", async () => {
		const lookup = mockLookup().mockRejectedValue(new Error("unexpected DNS"));
		await writeGate({ enabled: false });
		const event = webfetch("http://approval.invalid/private");
		expect(await setupGate().call(event)).toBeUndefined();
		expect(lookup).not.toHaveBeenCalled();
		expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
	});

	it.each(["approved", "denied", "error"] as const)("审批状态事件成对发送: %s", async (outcome) => {
		const { call, emitted } = setupGate([outcome === "approved" ? "Allow once" : "Deny"], () => {
			if (outcome === "error") throw new Error("UI unavailable");
		});
		const event = webfetch("http://10.0.0.1/private");
		const pending = call(event);
		if (outcome === "error") await expect(pending).rejects.toThrow();
		else await pending;
		expect(emitted).toEqual([
			{ type: "requested", toolCallId: event.toolCallId, toolName: event.toolName },
			{ type: "resolved", toolCallId: event.toolCallId, outcome: outcome === "approved" ? "approved" : "denied" },
		]);
		expect(readPrivateNetworkGrant(event.input) !== undefined).toBe(outcome === "approved");
	});

	it.each([
		["Deny", undefined],
		["Deny with instruction", "open a PR instead"],
	] as const)("拒绝推送时阻止执行：%s", async (choice, instruction) => {
		const { call, approval } = setupGate([choice], undefined, instruction);
		const result = await call(bash("git push origin main"));
		expect(result?.block).toBe(true);
		expect(approval).toHaveBeenCalledTimes(1);
		if (instruction) expect(result?.reason).toContain(instruction);
	});

	it("复合命令只触发一次审批，同时展示覆盖和继承的原因", async () => {
		await setShellFacts({ release: { reason: "请确认远端仓库和分支。" } });
		const { call, approval } = setupGate(["Allow once"]);
		// 临时目录内的 git clean 可豁免；此处验证普通工作区的复合审批。
		expect(await call(bash("git push origin main && git clean -fd"), systemPath("workspace"))).toBeUndefined();
		expect(approval).toHaveBeenCalledTimes(1);
		expect(approval.mock.calls[0]?.[0].decision.items.map(item => item.reason)).toEqual(expect.arrayContaining(["请确认远端仓库和分支。", "确认清理范围"]));
	});

	it("会话只放行同一目录内已批准的子命令", async () => {
		const { call, approval } = setupGate(["Allow for session", "Deny", "Deny"]);
		expect(await call(bash("echo first && git push origin main"))).toBeUndefined();
		expect(await call(bash("echo changed && git push origin main"))).toBeUndefined();
		expect(await call(bash("git push origin dev"))).toMatchObject({ block: true });
		const cwd = path.join(dir, "other");
		await mkdir(cwd);
		expect(await call(bash("git push origin main"), cwd)).toMatchObject({ block: true });
		expect(approval).toHaveBeenCalledTimes(3);
	});

	it("同一命令改用启动脚本后需重新审批", async () => {
		delete process.env.BASH_ENV;
		const { call, approval } = setupGate(["Allow for session", "Deny"]);
		expect(await call(bash("git push origin main"))).toBeUndefined();
		process.env.BASH_ENV = path.join(dir, "init.sh");
		expect(await call(bash("git push origin main"))).toMatchObject({ block: true });
		expect(approval).toHaveBeenCalledTimes(2);
	});

	it("有待审批单元不能精确记忆时仅允许单次放行", async () => {
		const { call, approval } = setupGate(["Allow once", "Deny"]);
		expect(await call(bash('read output; git push origin main >"$output"'))).toBeUndefined();
		expect(approval.mock.calls[0]?.[0].options).toEqual(["Allow once", "Deny", "Deny with instruction"]);
		expect(await call(bash("git push origin main"))).toMatchObject({ block: true });
		expect(approval).toHaveBeenCalledTimes(2);
	});

	it.each([
		["已由 request builder 证明的临时目录脚本不触发审批", () => bash(`tmpdir=$(mktemp -d)\nprintf content > "$tmpdir/result"\nrm -rf "$tmpdir"`)],
		["write 写入运行时临时目录后代不触发审批", () => write(path.join(dir, "file"))],
	] as const)("%s", async (_name, event) => {
		const { call, approval } = setupGate();
		expect(await call(event())).toBeUndefined();
		expect(approval).toHaveBeenCalledTimes(0);
	});

	it.each([
		[{}, 0, false],
		[{ tools: { webfetch: ask } }, 1, false],
		[{ tools: { webfetch: { facts: { "no-fetch": { action: "deny", match_all: true, reason: "offline" } } } } }, 0, true],
	] as const)("公网 webfetch 遵循工具策略且不签发私网授权: %j", async (config, prompts, blocked) => {
		await writeGate(config);
		const event = webfetch("https://8.8.8.8/docs");
		const { call, approval } = setupGate(["Allow once"]);
		expect((await call(event))?.block === true).toBe(blocked);
		expect(approval).toHaveBeenCalledTimes(prompts);
		expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
	});

	it("同一会话的文件授权只匹配原工具和路径；新拒绝规则立即生效", async () => {
		const file = systemPath("project", "app.conf");
		await setTools({ write: ask, edit: ask });
		const { call, approval } = setupGate(["Allow for session", "Deny", "Deny"]);
		expect(await call(write(file))).toBeUndefined();
		expect(await call(write(file))).toBeUndefined();
		expect(await call(edit(file))).toMatchObject({ block: true });
		expect(await call(write(`${file}.bak`))).toMatchObject({ block: true });
		await setTools({ write: { facts: { locked: { match_all: true, action: "deny", reason: "Files are read-only." } } } });
		expect(await call(write(file))).toMatchObject({ block: true, reason: 'Blocked by Approval Gate rule "locked": Files are read-only.' });
		expect(approval).toHaveBeenCalledTimes(3);
	});

	it("可按工具为技能路径配置不同动作", async () => {
		const path_globs = ["skill://**"];
		await setTools({
			write: { facts: { "skill-modification": { path_globs, action: "ask", reason: "Review changes to agent skills." } } },
			edit: { facts: { "skill-modification": { path_globs, action: "deny", reason: "locked" } } },
		});
		const { call, approval } = setupGate(["Allow once"]);
		loadSkill(dir);
		expect(await call(write("skill://demo/SKILL.md"))).toBeUndefined();
		expect(await call(edit("skill://demo/SKILL.md"))).toMatchObject({ block: true, reason: expect.stringContaining("locked") });
		expect(approval).toHaveBeenCalledTimes(1);
	});

	it("仅拒绝公网的规则不影响私网审批", async () => {
		await setTools({ webfetch: { facts: {
			"no-public": { action: "deny", network_scope: "public", reason: "intranet only" },
		} } });
		const { call, approval } = setupGate(["Allow once"]);
		expect(await call(webfetch("https://8.8.8.8/docs"))).toMatchObject({ block: true, reason: expect.stringContaining("no-public") });
		const event = webfetch("http://10.0.0.1/docs");
		expect(await call(event)).toBeUndefined();
		expect(approval).toHaveBeenCalledTimes(1);
		expect(readPrivateNetworkGrant(event.input)).toBeDefined();
	});

	it("同一 origin 的公网会话放行不覆盖新的私网审批", async () => {
		await setTools({ webfetch: ask });
		mockLookup().mockResolvedValueOnce([{ address: "8.8.8.8", family: 4 }]).mockResolvedValueOnce([{ address: "10.0.0.1", family: 4 }]);
		const { call, approval } = setupGate(["Allow for session", "Deny"]);
		const url = "http://service.test/docs";
		expect(await call(webfetch(url))).toBeUndefined();
		const event = webfetch(url);
		expect(await call(event)).toMatchObject({ block: true });
		expect(approval).toHaveBeenCalledTimes(2);
		expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
	});

	it("预检 DNS 失败不继续执行未分类的请求", async () => {
		mockLookup().mockRejectedValue(new Error("lookup failed"));
		const event = webfetch("http://service.test/");
		expect(await setupGate().call(event)).toMatchObject({ block: true, reason: expect.stringContaining("DNS_FAILED") });
		expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
	});

	it("webfetch 直连回环无需审批，并为当前调用固定地址", async () => {
		const { call, approval } = setupGate();
		const event = webfetch("http://127.0.0.1:8080/private");
		expect(await call(event)).toBeUndefined();
		expect(approval).toHaveBeenCalledTimes(0);
		expect(readPrivateNetworkGrant(event.input)).toEqual({
			scope: "loopback",
			origin: "http://127.0.0.1:8080",
			hostname: "127.0.0.1",
			addresses: [{ address: "127.0.0.1", family: 4 }],
		});
		expect(JSON.stringify(event.input)).toBe('{"url":"http://127.0.0.1:8080/private"}');
	});

	it("可单独拒绝直连回环", async () => {
		await setTools({ webfetch: { facts: {
			"no-loopback": { network_scope: "loopback", action: "deny", reason: "Local services are private." },
		} } });
		const event = webfetch("http://[::1]/");
		expect(await setupGate().call(event)).toMatchObject({ block: true, reason: 'Blocked by Approval Gate rule "no-loopback": Local services are private.' });
		expect(readPrivateNetworkGrant(event.input)).toBeUndefined();
	});

	it("通过代理访问回环仍按私网询问", async () => {
		await writeFile(configFile("web-tools"), JSON.stringify({ network: { proxy: { enabled: true, http_proxy: "http://proxy.test" } } }));
		const event = webfetch("http://127.0.0.2/");
		const { call, approval } = setupGate(["Allow once"]);
		expect(await call(event)).toBeUndefined();
		expect(approval).toHaveBeenCalledTimes(1);
		expect(readPrivateNetworkGrant(event.input)?.scope).toBe("private");
	});

	it("webfetch 私网 origin 可按会话记忆并为每次调用重新签发授权", async () => {
		const { call, approval } = setupGate(["Allow for session", "Deny"]);
		const first = webfetch("http://10.0.0.1:8080/first");
		const second = webfetch("http://10.0.0.1:8080/second");
		expect(await call(first)).toBeUndefined();
		expect(await call(second)).toBeUndefined();
		expect(approval).toHaveBeenCalledTimes(1);
		expect(readPrivateNetworkGrant(first.input)).toBeDefined();
		expect(readPrivateNetworkGrant(second.input)).toBeDefined();
		const other = webfetch("http://10.0.0.1:9090/first");
		expect(await call(other)).toMatchObject({ block: true });
		expect(readPrivateNetworkGrant(other.input)).toBeUndefined();
	});

	it("组合拒绝时不询问，只返回规则 ID 和配置原因", async () => {
		const reason = "项目配置不得对外传输。";
		await setTools({ shell: {
			facts: { settings: { commands: { read: { command: ["cat"], arg_globs: ["**/.env.local"] } } } },
			combinations: { publish: { all: ["settings", "release"], action: "deny", reason } },
		} });
		const { call, approval } = setupGate();
		const result = await call(bash("cat project/.env.local; git push origin private-branch"));
		expect(result).toEqual({ block: true, reason: `Blocked by Approval Gate rule "publish": ${reason}` });
		expect(approval).toHaveBeenCalledTimes(0);
	});

	it.each(["bash", "write", "edit"] as const)("%s 的审批内容移除控制序列并保留 Unicode", async (tool) => {
		const payload = "审批内容\u001b[2J中文\u001b]0;injected-title\u0007\u001b_Ginjected-image\u001b\\\u001b]0;first\u001b\\保留\u001b]0;second\u001b\\";
		await setTools({ shell: ask, write: ask, edit: ask });
		const file = systemPath("project", "文件");
		const event = tool === "bash" ? bash(`echo '${payload}'`)
			: tool === "write" ? write(file, payload) : edit(file, payload);
		const { call, approval } = setupGate(["Deny"]);
		await call(event);
		const request = approval.mock.calls[0]?.[0].request;
		if (!request) throw new Error("未收到审批请求");
		const output = "units" in request ? approvalText(request.detail.command) : JSON.stringify(targetApprovalDetails(request));
		expect(output).not.toMatch(/[\x1b\x07]/u);
		expect(output).not.toContain("injected-title");
		expect(output).not.toContain("injected-image");
		expect(output).toContain("审批内容中文保留");
	});

	it.each(["bash", "powershell"] as const)("%s 的审批默认不展示由敏感环境展开的子脚本", async (shell) => {
		const command = shell === "bash" ? 'bash -c "$SCRIPT_TOKEN"' : 'Invoke-Expression $env:SCRIPT_TOKEN';
		const script = "echo demo-only";
		const request = await shellRequest(shell, command, dir, { SCRIPT_TOKEN: script });
		const unit = request.units.find(({ target }) => target.value === script);
		if (!unit) throw new Error("缺少子脚本单元");
		expect(approvalTarget(request, unit)).not.toContain(script);
	});

	it.each([
		bash('git push "$DEPLOY_TOKEN" main'), webfetch("http://127.0.0.1/report?token=sample"),
	])("敏感调用只等待人工批准，不读取历史或请求审批模型：$toolName", async event => {
		process.env.DEPLOY_TOKEN = "fixture-value";
		await writeFile(configFile("shell-tools"), JSON.stringify({ environment: { inherit: true, remove_name_regex: ["^(?!DEPLOY_TOKEN$).+"] } }));
		await writeGate({ ai_review: { enabled: true, model: "local/review" }, tools: { webfetch: ask } });
		const { call, approval, context } = setupGate(["Allow once"]);
		const branch = vi.spyOn(context.sessionManager, "getBranch");
		const resolve = vi.spyOn(context.modelRegistry, "resolveModel");
		expect(await call(event)).toBeUndefined();
		expect(approval.mock.calls[0]?.[0].review).toBe("unavailable");
		expect(branch).not.toHaveBeenCalled();
		expect(resolve).not.toHaveBeenCalled();
	});
});

function mockLookup() {
	const resolver: { lookup(host: string, options: { all: true }): Promise<LookupAddress[]> } = dns;
	return vi.spyOn(resolver, "lookup");
}

async function loadSkillFile(folder: string, name: string, content: string) {
	const root = path.join(dir, folder);
	await mkdir(root);
	await writeFile(path.join(root, name), content);
	loadSkill(root);
}

function loadSkill(root: string) {
	for (const entry of loadedSkill(root)) {
		if (entry.type === "custom") sessionManager.appendCustomEntry(entry.customType, entry.data);
	}
}

function systemPath(...segments: string[]): string {
	return path.join(path.parse(dir).root, ...segments);
}

function bash(command: string): ToolCallEvent {
	return { type: "tool_call", toolName: "bash", toolCallId: `bash-${command}`, input: { command } };
}

function powershell(command: string, toolCallId = `powershell-${command}`): ToolCallEvent {
	return { type: "tool_call", toolName: "powershell", toolCallId, input: { command } };
}

function write(filePath: string, content = "x"): ToolCallEvent {
	return { type: "tool_call", toolName: "write", toolCallId: `write-${filePath}`, input: { path: filePath, content } };
}

function edit(filePath: string, old = "a"): ToolCallEvent {
	return { type: "tool_call", toolName: "edit", toolCallId: `edit-${filePath}`, input: { path: filePath, edits: [{ old, new: "b" }] } };
}

function webfetch(url: string): ToolCallEvent {
	return { type: "tool_call", toolName: "webfetch", toolCallId: `webfetch-${url}`, input: { url } };
}
