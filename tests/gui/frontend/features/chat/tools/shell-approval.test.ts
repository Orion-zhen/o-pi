import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import { localApprovalPaths } from "../../../../../helpers/approval-paths.ts";
import { APPROVAL_OPTIONS } from "../../../../../../src/harness/tools/approval/review/dialog-types.ts";
import type { ApprovalDecision, ApprovalUnit, ShellApprovalRequest } from "../../../../../../src/harness/tools/approval/types.ts";
import { buildBashApprovalRequest } from "../../../../../../src/harness/tools/approval/request/bash/parse.ts";
import { buildPowerShellApprovalRequest } from "../../../../../../src/harness/tools/approval/request/powershell/parse.ts";
import { evaluateShellGatePolicy } from "../../../../../../src/harness/tools/approval/rules/policy.ts";
import { SessionApprovalStore } from "../../../../../../src/harness/tools/approval/rules/store.ts";
import { SessionDialogs } from "../../../../../../src/harness/runtime/host/session/dialogs.ts";
import { ShellApproval } from "../../../../../../src/gui/frontend/features/chat/tools/shell-approval.tsx";
import type { ShellApprovalDetails } from "../../../../../../src/harness/runtime/presentation/protocol/state.ts";

const command = `printf '%s' '${"中文🧪".repeat(90)}<script>alert(1)</script>' > output.txt`;
const request: ShellApprovalRequest = {
	tool: "bash", pipelines: [], allowSessionMemory: true, cwd: "/project", detail: { command },
	units: [{ action: "write_redirect", target: { kind: "path", value: "/project/output.txt" }, remember: true }],
};
const decision: Extract<ApprovalDecision, { kind: "ask" }> = {
	kind: "ask", reason: "写入项目文件", items: request.units.map((unit) => ({ unit, reason: "写入项目文件" })),
};
function render(approval: ShellApprovalDetails) {
	return parseHTML(renderToStaticMarkup(createElement(ShellApproval, { approval, reveal: vi.fn() }))).document;
}

describe("Shell 审批呈现", () => {
	it("审批完整显示长命令和写入目标，允许一次后拒绝重复响应", async () => {
		const dialogs = new SessionDialogs(() => {}, () => 0);
		const pending = dialogs.approve({ ...request, detail: { command: command.replace("中文🧪", "\x1b[31m中文🧪\x1b[0m") } },
			decision, APPROVAL_OPTIONS, {});
		const dialog = dialogs.list()[0];
		if (dialog?.kind !== "shellApproval") throw new Error("缺少审批弹窗");
		const document = render(dialog.approval);
		expect(document.querySelector("figure code.language-bash")?.textContent).toBe(command);
		expect(document.querySelector("script")).toBeNull();
		expect(document.querySelector(".approval-target")?.textContent).toBe("/project/output.txt");
		expect(document.querySelector(".approval-reason")?.textContent).toContain("写入项目文件");
		expect(document.querySelector(".approval-environment")).toBeNull();
		expect(dialog.options).toEqual([
			{ label: "允许一次", value: "Allow once" }, { label: "本会话允许", value: "Allow for session" },
			{ label: "拒绝", value: "Deny" }, { label: "拒绝并说明", value: "Deny with instruction" },
		]);
		dialogs.respond({ id: dialog.id, value: "Allow once" });
		await expect(pending).resolves.toEqual({ kind: "approved" });
		expect(() => dialogs.respond({ id: dialog.id, value: "Allow once" })).toThrow();
	});

	it("PowerShell 的命令和语法标识通过同一审批面板传递", async () => {
		const dialogs = new SessionDialogs(() => {}, () => 0);
		const command = "git push origin main";
		const request = await buildPowerShellApprovalRequest(command, { command, cwd: "/project", env: {} }, localApprovalPaths);
		const reason = "确认推送到远端";
		const pending = dialogs.approve(request, { kind: "ask", reason, items: request.units.map((unit) => ({ unit, reason })) },
			APPROVAL_OPTIONS, {});
		const [dialog] = dialogs.list();
		if (dialog?.kind !== "shellApproval") throw new Error("缺少命令审批弹窗");
		expect(dialog.title).toBe("执行 PowerShell 命令");
		const document = render(dialog.approval);
		expect(document.querySelector("figure code.language-powershell")?.textContent).toBe(command);
		expect(document.querySelector(".approval-reason")?.textContent).toContain(reason);
		dialogs.respond({ id: dialog.id, value: "Deny" });
		await expect(pending).resolves.toEqual({ kind: "denied" });
	});

	it("整条 PowerShell 命令需确认时显示无法确定的源参数", async () => {
		const command = "Get-Content $report";
		const r = await buildPowerShellApprovalRequest(command, { command, cwd: "/project", env: {} }, localApprovalPaths);
		const { decision } = evaluateShellGatePolicy(r, { windows: process.platform === "win32", default_action: "allow", combinations: {}, facts: {
			review: { match_all: true, action: "ask", reason: "确认读取", commands: [] },
		} }, new SessionApprovalStore());
		if (decision.kind !== "ask") throw new Error("读取应当询问");
		const dialogs = new SessionDialogs(() => {}, () => 0);
		const pending = dialogs.approve(r, decision, ["Allow once", "Deny", "Deny with instruction"], {});
		const [dialog] = dialogs.list();
		if (dialog?.kind !== "shellApproval") throw new Error("缺少审批弹窗");
		expect(dialog.approval.items).toMatchObject([{ target: command, reason: expect.stringMatching(/确认读取.*Unresolved argument at 1:13: \$report/u) }]);
		dialogs.cancel(); await pending;
	});

	it("免密 sudo 执行结束时关闭原审批，期间没有密码框", async () => {
		const dialogs = new SessionDialogs(() => {}, () => 0);
		const request = await buildBashApprovalRequest("sudo id", { cwd: "/project", command: "sudo id", env: {} }, { runtime: localApprovalPaths, askpass: true });
		const owner = { refreshDialogs() {} };
		const pending = dialogs.approve(request, { kind: "ask", reason: "sudo", items: request.units.map((unit) => ({ unit, reason: "sudo" })) }, ["Allow once", "Deny", "Deny with instruction"], {}, "call");
		const [approval] = dialogs.list();
		if (!approval) throw new Error("缺少审批");
		dialogs.respond({ id: approval.id, value: "Allow once" }, owner);
		await expect(pending).resolves.toMatchObject({ kind: "approved" });
		expect(dialogs.sudoFor(owner)?.dialog).toMatchObject({ id: approval.id, stage: { kind: "waiting" } });
		dialogs.finishSudo("call");
		expect(dialogs.sudoFor(owner)).toBeUndefined();
	});

	it.each(["bash", "powershell"])("%s 敏感环境值可查看，默认视图和路径都隐藏原值", async (shell) => {
		const dialogs = new SessionDialogs(() => {}, () => 0);
		const expression = shell === "bash" ? "${ACCESS_TOKEN#label-}" : "$env:ACCESS_TOKEN";
		const command = `${shell === "bash" ? "echo" : "Write-Output ok"} >"${expression}.log"`;
		const call = { cwd: "/project", command, env: { ACCESS_TOKEN: "label-private-value" } };
		const request = shell === "bash" ? await buildBashApprovalRequest(command, call, { runtime: localApprovalPaths, askpass: true }) : await buildPowerShellApprovalRequest(command, call, localApprovalPaths);
		const unit = request.units.find(({ action }) => action === "write_redirect");
		if (!unit) throw new Error("缺少重定向");
		const pending = dialogs.approve(request, { kind: "ask", reason: "target", items: [{ unit, reason: "target" }] }, ["Allow once", "Deny", "Deny with instruction"], {});
		const dialog = dialogs.list()[0];
		if (dialog?.kind !== "shellApproval") throw new Error("缺少审批弹窗");
		expect(JSON.stringify(dialogs.list())).not.toContain("private-value");
		expect(dialog.approval.items[0]?.target).toContain(expression);
		expect(dialogs.reveal(dialog.id).items[0]?.target).toContain("private-value.log");
		dialogs.cancel();
		await pending;
		expect(() => dialogs.reveal(dialog.id)).toThrow();
	});

	it("结构化审批沿用超时取消，不会自动批准", async () => {
		vi.useFakeTimers();
		try {
			const dialogs = new SessionDialogs(() => {}, () => 0);
			const pending = dialogs.approve(request, decision, APPROVAL_OPTIONS, { timeout: 1000 });
			expect(dialogs.list()[0]?.deadline).toBe(Date.now() + 1000);
			await vi.advanceTimersByTimeAsync(1000);
			await expect(pending).resolves.toEqual({ kind: "denied" });
			expect(dialogs.list()).toEqual([]);
		} finally { vi.useRealTimers(); }
	});

	it("拒绝后说明超时只跳过说明，原审批响应失效", async () => {
		vi.useFakeTimers();
		try {
			const dialogs = new SessionDialogs(() => {}, () => 0);
			const pending = dialogs.approve(request, decision, APPROVAL_OPTIONS, { timeout: 1000 });
			const [approval] = dialogs.list();
			if (!approval) throw new Error("缺少审批");
			await vi.advanceTimersByTimeAsync(800);
			dialogs.respond({ id: approval.id, value: "Deny with instruction" });
			await vi.advanceTimersByTimeAsync(200);
			expect(dialogs.list()[0]).toMatchObject({ id: approval.id, stage: { kind: "instruction" } });
			expect(() => dialogs.respond({ id: approval.id, value: "Allow once" })).toThrow();
			await vi.advanceTimersByTimeAsync(1000);
			await expect(pending).resolves.toEqual({ kind: "denied" });
			expect(dialogs.list()).toEqual([]);
		} finally { vi.useRealTimers(); }
	});

	it("拒绝写入文件时可查看拟写入内容并跳过说明", async () => {
		const dialogs = new SessionDialogs(() => {}, () => 0);
		const unit: ApprovalUnit = { action: "write_file", target: { kind: "path", value: "/project/a.txt" }, remember: true };
		const pending = dialogs.approve({ tool: "write", cwd: "/project", unit, detail: { path: "a.txt", content: "hello" } },
			{ kind: "ask", reason: "write", items: [{ unit, reason: "write" }] }, APPROVAL_OPTIONS, {});
		const [dialog] = dialogs.list();
		if (dialog?.kind !== "toolApproval") throw new Error("缺少文件审批");
		expect(dialog.title).toBe("写入文件");
		expect(dialog.reason).toBe("write");
		expect(dialog.approval.detail).toMatchObject({ content: "hello" });
		dialogs.respond({ id: dialog.id, value: "Deny with instruction" });
		const [instruction] = dialogs.list();
		if (instruction?.kind !== "toolApproval" || instruction.stage.kind !== "instruction") throw new Error("缺少说明阶段");
		dialogs.respond({ id: dialog.id, token: instruction.stage.token, value: null });
		await expect(pending).resolves.toEqual({ kind: "denied" });
	});

	it("仅在审批目标不同于完整命令时单列子命令", () => {
		const command = "git push origin main";
		const approval: ShellApprovalDetails = {
			shell: "bash", cwd: request.cwd, command, environment: [],
			items: [{ kind: "command", action: "execute", target: command, reason: "需要确认执行" }],
		};
		const same = render(approval);
		expect(same.querySelectorAll("pre code")).toHaveLength(1);
		expect(same.querySelector(".approval-reason")?.textContent).toContain("需要确认执行");
		expect(same.querySelector("figcaption")?.textContent).toBe("完整命令");
		const full = `git status && ${command}`;
		expect([...render({ ...approval, command: full }).querySelectorAll("figure")].map(block => [block.querySelector("figcaption")?.textContent, block.querySelector("code")?.textContent]))
			.toEqual([["需确认的子命令", command], ["完整命令", full]]);
	});
});
