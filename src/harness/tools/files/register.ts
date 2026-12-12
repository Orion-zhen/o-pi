import { isDeepStrictEqual } from "node:util";
import type { EntryWriter } from "../../session/contracts.ts";
import type { SessionStartEvent, MessageEndEvent, ToolExecutionStartEvent, ToolCallEvent, ToolResultEvent, ToolExecutionEndEvent, SessionShutdownEvent } from "../../session/events.ts";
import type { ToolContext } from "../../session/tools/context.ts";
import type { AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";
import { lsParameters } from "./ls/schema.ts";
import { findParameters } from "./find/schema.ts";
import { grepParameters } from "./grep/schema.ts";
import { readParameters } from "./read/schema.ts";
import { readOutputSchema } from "./output/read-output.ts";
import { writeParameters } from "./write/schema.ts";
import { editParameters } from "./edit/schema.ts";
import type { FileMutation } from "./workspace/local-tools.ts";
import { presentFileResult } from "./output/present.ts";
import type { FileCall } from "./workspace/calls.ts";
import { readPersistedObservations } from "./runtime/session-observation-state.ts";
import { type EditSuccess } from "./edit/types.ts";
import { type WriteSuccess } from "./write/types.ts";
import { editTelemetry } from "./telemetry/edit.ts";
import { findTelemetry } from "./telemetry/find.ts";
import { grepTelemetry } from "./telemetry/grep.ts";
import { lsTelemetry } from "./telemetry/ls.ts";
import { readTelemetry } from "./telemetry/read.ts";
import { writeTelemetry } from "./telemetry/write.ts";
import type { ToolOutcome } from "./shared/result.ts";
import { findOutputSchema, grepOutputSchema } from "./output/search-output.ts";
import { type MutationProgressDetails } from "./workspace/mutation/progress.ts";
import type { RegisterWorkspaceTool } from "../register.ts";
import type { FileWorkspace } from "./workspace/bind.ts";

function fileMutation(id: string, update: AgentToolUpdateCallback<MutationProgressDetails> | undefined): FileMutation {
	return { id, onUpdate: update && (details => {
		// Pi 的展示回调失败时，文件操作仍需正常完成。
		try { update({ content: [], details }); } catch {}
	}) };
}

export function createFileTools(registerTool: RegisterWorkspaceTool, append: EntryWriter["appendEntry"], workspace: FileWorkspace) {
	const { observations: observationHosts, batches } = workspace;

	async function runFileTool<C extends FileCall>(
		ctx: ToolContext,
		signal: AbortSignal | undefined,
		call: C,
		mutation?: FileMutation,
	) {
		const modelId = call[0] === "grep" ? ctx.model?.id : undefined;
		const result = await workspace.execute(ctx, call, signal, mutation);
		return presentFileResult<C[0]>(call[0], result, modelId);
	}

	registerTool({
		tool: {
			name: "ls",
			label: "ls",
			description: "List direct entries of one directory.",
			parameters: lsParameters,
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				return runFileTool(ctx, signal, ["ls", params]);
			},
		},
		repair: { singleStringField: "path", shape: "filePath" },
		telemetry: lsTelemetry,
	});

	registerTool({
		tool: {
			name: "find",
			label: "find",
			description: "Fuzzy-search file and directory paths.",
			parameters: findParameters,
			outputSchema: findOutputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				return runFileTool(ctx, signal, ["find", params]);
			},
		},
		repair: { singleStringField: "query", shape: "search" },
		telemetry: findTelemetry,
	});

	registerTool({
		tool: {
			name: "grep",
			label: "grep",
			description: "Search texts in the codebase.",
			parameters: grepParameters,
			outputSchema: grepOutputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				return runFileTool(ctx, signal, ["grep", params]);
			},
		},
		repair: { singleStringField: "query", shape: "search" },
		telemetry: grepTelemetry,
	});

	registerTool({
		tool: {
			name: "read",
			label: "read",
			description: "Read one text, image or PDF file.",
			parameters: readParameters,
			outputSchema: readOutputSchema,
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				return runFileTool(ctx, signal, ["read", params]);
			},
		},
		repair: { singleStringField: "path", shape: "filePath" },
		telemetry: readTelemetry,
	});

	registerTool<typeof writeParameters, ToolOutcome<WriteSuccess> | MutationProgressDetails>({
		tool: {
			name: "write",
			label: "write",
			description: "Create or overwrite one whole file.",
			parameters: writeParameters,
			async execute(toolCallId, params, signal, onUpdate, ctx) {
				return runFileTool(ctx, signal, ["write", params], fileMutation(toolCallId, onUpdate));
			},
		},
		repair: { shape: "write" },
		telemetry: writeTelemetry,
	});

	registerTool<typeof editParameters, ToolOutcome<EditSuccess> | MutationProgressDetails>({
		tool: {
			name: "edit",
			label: "edit",
			description: "Edit one previously read or written file with exact replacements.",
			parameters: editParameters,
			async execute(toolCallId, params, signal, onUpdate, ctx) {
				return runFileTool(ctx, signal, ["edit", params], fileMutation(toolCallId, onUpdate));
			},
		},
		repair: { shape: "edit" },
		telemetry: editTelemetry,
	});

	const nestedShells = new Map<string, { parent: string; done: PromiseWithResolvers<void> }>();
	return {
		start: async (event: SessionStartEvent, ctx: ToolContext) => {
			if (event.reason !== "reload") return;
			const branch = ctx.sessionManager.getBranch();
			for (const [key, owner] of observationHosts) {
				const observations = readPersistedObservations(branch, key);
				if (observations) await owner.restoreSession(ctx.sessionManager.getSessionId(), observations);
			}
		},

		messageEnd: async (event: MessageEndEvent) => {
			if (event.message.role !== "assistant") return;
			const ids = event.message.content.flatMap((item) =>
				item.type === "toolCall" && (item.name === "write" || item.name === "edit") ? [item.id] : []);
			if (ids.length >= 2) await batches.capture(ids);
		},
		toolStart: (event: ToolExecutionStartEvent) => batches.started(event.toolCallId),
		// 嵌套调用在入队前发出 execution_start，参数校验和审批钩子才位于执行队列内。
		beforeCall: async (event: ToolCallEvent, ctx: ToolContext) => {
			if (event.toolName !== "bash" && event.toolName !== "powershell") return;
			if (event.parentToolCallId !== undefined) nestedShells.set(event.toolCallId, { parent: event.parentToolCallId, done: Promise.withResolvers() });
			await workspace.beginMutation(event.toolCallId, ctx);
		},
		afterCall: async (event: ToolResultEvent) => {
			await workspace.endMutation(event.toolCallId, true);
			// 脚本取消后宿主命令可能还未退出。父结果必须晚于命令收尾，否则下一轮编辑会看到旧版本。
			await Promise.all([...nestedShells.values()].filter(call => call.parent === event.toolCallId).map(call => call.done.promise));
		},
		toolEnd: async (event: ToolExecutionEndEvent) => {
			try {
				await batches.ended(event.toolCallId);
				// 被阻止的调用没有 tool_result，不采纳文件变化。
				await workspace.endMutation(event.toolCallId, false);
			} finally {
				nestedShells.get(event.toolCallId)?.done.resolve();
				nestedShells.delete(event.toolCallId);
			}
		},
		close: async (event: SessionShutdownEvent, ctx: ToolContext) => {
			try {
				if (event.reason !== "reload") return;
				const branch = ctx.sessionManager.getBranch();
				for (const [key, owner] of observationHosts) {
					const observations = await owner.sessionObservations(ctx.sessionManager.getSessionId());
					if (!observations.length || isDeepStrictEqual(observations, readPersistedObservations(branch, key))) continue;
					append(key, { observations });
				}
			} finally {
				await workspace.dispose();
			}
		},
	};
}
