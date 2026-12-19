import { isDeepStrictEqual } from "node:util";
import type { EntryWriter } from "../../session/contracts.ts";
import type { ToolCallEvent, ToolResultEvent, ToolExecutionEndEvent } from "../../session/events.ts";
import type { ToolContext } from "../../session/tools/context.ts";
import type { AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";
import { fileParameters } from "./schema.ts";
import { readOutputSchema } from "./output/read-output.ts";
import type { FileMutation } from "./workspace/local-tools.ts";
import { presentFileResult } from "./output/present.ts";
import type { FileCall } from "./workspace/calls.ts";
import { readPersistedObservations } from "./runtime/session-observation-state.ts";
import { type EditSuccess } from "./edit/types.ts";
import { type WriteSuccess } from "./write/types.ts";
import { editTelemetry } from "./telemetry/edit.ts";
import { findTelemetry } from "./telemetry/find.ts";
import { grepTelemetry } from "./telemetry/grep.ts";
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

	function definition<K extends keyof typeof fileParameters>(name: K, description: string) {
		return { name, label: name, description, parameters: fileParameters[name] };
	}

	const searchRepair = { singleStringField: "query", shape: "search" } as const;
	const searchHints = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
	registerTool({
		tool: {
			...definition("find", "Fuzzy-search file and directory paths."),
			outputSchema: findOutputSchema, annotations: searchHints,
			execute: (_id, params, signal, _update, ctx) => runFileTool(ctx, signal, ["find", params]),
		},
		repair: searchRepair, telemetry: findTelemetry,
	});
	registerTool({
		tool: {
			...definition("grep", "Search texts in the codebase."),
			outputSchema: grepOutputSchema, annotations: searchHints,
			execute: (_id, params, signal, _update, ctx) => runFileTool(ctx, signal, ["grep", params]),
		},
		repair: searchRepair, telemetry: grepTelemetry,
	});
	registerTool({
		tool: {
			...definition("read", "Read one text, image or PDF file."),
			outputSchema: readOutputSchema,
			execute: (_id, params, signal, _update, ctx) => runFileTool(ctx, signal, ["read", params]),
		},
		repair: { singleStringField: "path", shape: "filePath" }, telemetry: readTelemetry,
	});
	registerTool<typeof fileParameters.write, ToolOutcome<WriteSuccess> | MutationProgressDetails>({
		tool: {
			...definition("write", "Create or overwrite one whole file."),
			execute: (id, params, signal, update, ctx) => runFileTool(ctx, signal, ["write", params], fileMutation(id, update)),
		},
		repair: { shape: "write" }, telemetry: writeTelemetry,
	});
	registerTool<typeof fileParameters.edit, ToolOutcome<EditSuccess> | MutationProgressDetails>({
		tool: {
			...definition("edit", "Edit one previously read or written file with exact replacements."),
			execute: (id, params, signal, update, ctx) => runFileTool(ctx, signal, ["edit", params], fileMutation(id, update)),
		},
		repair: { shape: "edit" }, telemetry: editTelemetry,
	});

	const nestedShells = new Map<string, { parent: string; done: PromiseWithResolvers<void> }>();
	return {
		async restore(ctx: ToolContext) {
			const branch = ctx.sessionManager.getBranch();
			for (const [key, owner] of observationHosts) {
				const observations = readPersistedObservations(branch, key);
				if (observations) await owner.restoreSession(observations);
			}
		},

		captureGroup(group: readonly { name: string; id: string }[]) {
			const ids = group.filter(call => call.name === "write" || call.name === "edit").map(call => call.id);
			if (ids.length >= 2) return batches.capture(ids);
		},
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
		async close(ctx: ToolContext, saveObservations: boolean) {
			try {
				if (!saveObservations) return;
				const branch = ctx.sessionManager.getBranch();
				for (const [key, owner] of observationHosts) {
					const observations = await owner.sessionObservations();
					if (!observations.length || isDeepStrictEqual(observations, readPersistedObservations(branch, key))) continue;
					append(key, { observations });
				}
			} finally {
				await workspace.dispose();
			}
		},
	};
}
