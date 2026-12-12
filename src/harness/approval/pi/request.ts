import type { ToolCallEvent } from "../../runtime/session/contracts.ts";
import path from "node:path";
import type { ShellParams } from "../../shell-tools/prepare.ts";
import type { WriteParams } from "../../file-tools/write/types.ts";
import type { EditParams } from "../../file-tools/edit/types.ts";
import { normalizeMountRoot, resolveNativeInputPath } from "../../filesystem/kernel/access-policy.ts";
import { rulePath, type ApprovalPaths } from "../request/path.ts";
import type { FileApprovalRequest, WebFetchApprovalRequest, WebFetchTarget } from "../types.ts";

export type ApprovalToolCall = Pick<ToolCallEvent, "type" | "toolCallId"> & (
	| { toolName: "bash"; input: ShellParams }
	| { toolName: "powershell"; input: ShellParams }
	| { toolName: "webfetch"; input: { url: string } }
	| { toolName: "write"; input: WriteParams }
	| { toolName: "edit"; input: EditParams }
);

/** Pi 在 tool_call 前已按注册工具的 schema 校验参数。 */
export function isApprovalToolCall(event: ToolCallEvent): event is ToolCallEvent & ApprovalToolCall {
	return event.toolName === "bash" || event.toolName === "powershell" || event.toolName === "write" || event.toolName === "edit" || event.toolName === "webfetch";
}

export function buildFileApprovalRequest(event: Extract<ApprovalToolCall, { toolName: "write" | "edit" }>, cwd: string, site: ApprovalPaths, mountKey?: string): FileApprovalRequest {
	const input = event.input.path;
	const { pathApi: paths, homeDirectory, isTemporaryPath } = site;
	cwd = rulePath(paths.resolve(cwd), paths);
	const target = input.startsWith("skill://") ? normalizeMountRoot(input) : rulePath(resolveNativeInputPath(cwd, input, homeDirectory, paths), paths);
	const file = {
		target: { kind: "path", value: target, ...(mountKey !== undefined && { mountKey }) },
		...(isTemporaryPath(target) && { effect_scope: "temporary" as const }),
		remember: true,
	} as const;
	return event.toolName === "write"
		? { tool: "write", cwd, unit: { ...file, action: "write_file" }, detail: { path: target, content: event.input.content } }
		: { tool: "edit", cwd, unit: { ...file, action: "edit_file" }, detail: { path: target, edits: event.input.edits } };
}

export function buildWebFetchApprovalRequest(cwd: string, target: WebFetchTarget): WebFetchApprovalRequest {
	return {
		tool: "webfetch", cwd: rulePath(path.resolve(cwd)), detail: target,
		unit: { action: "fetch_url", target: { kind: "url", value: target.origin }, remember: true },
	};
}
