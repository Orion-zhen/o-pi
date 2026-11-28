import { type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { lsParameters } from "../file-tools/ls/schema.ts";
import { findParameters } from "../file-tools/find/schema.ts";
import { grepParameters } from "../file-tools/grep/schema.ts";
import { readParameters } from "../file-tools/read/schema.ts";
import { writeParameters } from "../file-tools/write/schema.ts";
import { editParameters } from "../file-tools/edit/schema.ts";
import { failedToolResult, type MutationRuntime } from "../file-tools/pi/invocation.ts";
import { FileToolsHost } from "../file-tools/runtime/host.ts";
import { createGrepAdapter } from "../file-tools/pi/adapters/grep.ts";
import { type SessionMutationScope } from "../file-tools/runtime/session-mutation.ts";
import {
	createPersistedObservationState,
	FILE_TOOLS_OBSERVATION_STATE,
	readPersistedObservationState,
} from "../file-tools/runtime/session-observation-state.ts";
import { type EditSuccess } from "../file-tools/edit/types.ts";
import { type WriteSuccess } from "../file-tools/write/types.ts";
import { editTelemetry } from "../file-tools/telemetry/edit.ts";
import { findTelemetry } from "../file-tools/telemetry/find.ts";
import { grepTelemetry } from "../file-tools/telemetry/grep.ts";
import { lsTelemetry } from "../file-tools/telemetry/ls.ts";
import { readTelemetry } from "../file-tools/telemetry/read.ts";
import { writeTelemetry } from "../file-tools/telemetry/write.ts";
import { isFailed, type ToolOutcome } from "../file-tools/shared/result.ts";
import { findOutputSchema, grepOutputSchema } from "../file-tools/pi/search-output.ts";
import { readOutputSchema } from "../file-tools/pi/read-output.ts";
import { MutationBatchCoordinator } from "../file-tools/pi/mutation-batch.ts";
import { type MutationProgressCallback, type MutationProgressDetails } from "../file-tools/pi/progress.ts";
import { createToolRegistrar, type ToolTelemetrySink } from "../register-tool.ts";
import type { LoadLsp } from "../lsp/file-operations.ts";
import type { SshFileRoutes } from "../ssh/file-routes.ts";
import { buildSkillFilesystemAccess } from "../skill-context/resources.ts";
import { SkillBranchState } from "../skill-context/state.ts";

export default function fileTools(pi: ExtensionAPI, telemetry?: ToolTelemetrySink, ssh?: { files: SshFileRoutes; lsp: LoadLsp }): void {
	const remote = ssh?.files;
	const lsp = ssh?.lsp ?? (async () => (await import("../lsp/index.ts")).lspManager);
	const registerTool = createToolRegistrar(pi, telemetry);
	const host = remote?.workspace.host ?? new FileToolsHost();
	const observationHosts = new Map([[FILE_TOOLS_OBSERVATION_STATE, host]]);
	if (remote?.localSkills) observationHosts.set(`${FILE_TOOLS_OBSERVATION_STATE}.skills`, remote.localSkills);
	const grep = createGrepAdapter();
	const mutationBatches = new MutationBatchCoordinator(lsp);
	const sessionMutations = new Map<string, SessionMutationScope>();
	const skills = new SkillBranchState();

	async function runFileTool<T>(
		ctx: ExtensionContext,
		signal: AbortSignal | undefined,
		params: { path?: string | string[] },
		execute: (runtime: MutationRuntime) => Promise<T>,
		mutation?: { id: string; onUpdate: MutationProgressCallback | undefined },
	) {
		const batch = mutation && mutationBatches.invocation(mutation.id);
		try {
			const route = remote
				? remote.resolveCall(ctx, params)
				: { host, cwd: ctx.cwd, pathAccess: buildSkillFilesystemAccess(skills.read(ctx.sessionManager)) };
			if (isFailed(route)) return failedToolResult(route);
			return await execute({
				...route,
				sessionId: ctx.sessionManager.getSessionId(),
				trustedRemote: !!remote && route.host === host && ctx.isProjectTrusted(),
				...(route.host === host && { lsp }),
				...(signal && { signal }),
				...(batch && { batch }),
				...(mutation?.onUpdate && { onUpdate: mutation.onUpdate }),
			});
		} finally {
			batch?.settle();
		}
	}

	registerTool({
		tool: {
			name: "ls",
			label: "ls",
			description: "List direct entries of one directory.",
			promptSnippet: "list one directory",
			parameters: lsParameters,
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				return runFileTool(ctx, signal, params, async runtime =>
					(await import("../file-tools/pi/adapters/ls.ts")).executeLs(params, runtime));
			},
		},
		repair: { singleStringField: "path", pathFields: ["path"] },
		telemetry: lsTelemetry,
	});

	registerTool({
		tool: {
			name: "find",
			label: "find",
			description: "Fuzzy-search file and directory paths.",
			promptSnippet: "fuzzy-search paths",
			parameters: findParameters,
			outputSchema: findOutputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				return runFileTool(ctx, signal, params, async runtime =>
					(await import("../file-tools/pi/adapters/find.ts")).executeFind(params, runtime));
			},
		},
		repair: { singleStringField: "query", pathFields: ["path"], pathListFields: ["path"] },
		telemetry: findTelemetry,
	});

	registerTool({
		tool: {
			name: "grep",
			label: "grep",
			description: "Search texts in the codebase.",
			promptSnippet: "locate relevant code",
			parameters: grepParameters,
			outputSchema: grepOutputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				return runFileTool(ctx, signal, params, runtime => grep.execute(params, {
					...runtime, tokenScope: ctx.model ? { provider: ctx.model.provider, modelId: ctx.model.id } : {},
				}));
			},
		},
		repair: { singleStringField: "query", pathFields: ["path"], pathListFields: ["path"] },
		telemetry: grepTelemetry,
	});

	registerTool({
		tool: {
			name: "read",
			label: "read",
			description: "Read one text, image or PDF file.",
			promptSnippet: "read one file",
			parameters: readParameters,
			outputSchema: readOutputSchema,
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				return runFileTool(ctx, signal, params, async runtime =>
					(await import("../file-tools/pi/adapters/read.ts")).executeRead(params, runtime));
			},
		},
		repair: {
			singleStringField: "path",
			pathFields: ["path"],
		},
		telemetry: readTelemetry,
	});

	registerTool<typeof writeParameters, ToolOutcome<WriteSuccess> | MutationProgressDetails>({
		tool: {
			name: "write",
			label: "write",
			description: "Create or overwrite one whole file.",
			promptSnippet: "write one whole file",
			parameters: writeParameters,
			async execute(toolCallId, params, signal, onUpdate, ctx) {
				return runFileTool(ctx, signal, params, async runtime =>
					(await import("../file-tools/pi/adapters/write.ts")).executeWrite(params, runtime), { id: toolCallId, onUpdate });
			},
		},
		repair: {
			pathFields: ["path"],
			aliases: {
				text: "content",
				contents: "content",
			},
		},
		telemetry: writeTelemetry,
	});

	registerTool<typeof editParameters, ToolOutcome<EditSuccess> | MutationProgressDetails>({
		tool: {
			name: "edit",
			label: "edit",
			description: "Edit one previously read or written file with exact replacements.",
			promptSnippet: "edit one known file",
			parameters: editParameters,
			async execute(toolCallId, params, signal, onUpdate, ctx) {
				return runFileTool(ctx, signal, params, async runtime =>
					(await import("../file-tools/pi/adapters/edit.ts")).executeEdit(params, runtime), { id: toolCallId, onUpdate });
			},
		},
		repair: {
			pathFields: ["path"],
			aliases: {
				oldText: "old",
				newText: "new",
			},
			nestedAliases: {
				"edits.*.oldText": "old",
				"edits.*.newText": "new",
			},
			objectArrayFromFields: [{ arrayField: "edits", fields: ["old", "new"] }],
		},
		telemetry: editTelemetry,
	});

	pi.on("session_start", (event, ctx) => {
		if (event.reason !== "reload") return;
		const branch = ctx.sessionManager.getBranch();
		for (const [key, owner] of observationHosts) {
			const persisted = readPersistedObservationState(branch, key);
			if (persisted) owner.restoreSession(ctx.sessionManager.getSessionId(), persisted.observations);
		}
	});

	pi.on("message_end", (event) => {
		if (event.message.role !== "assistant") return;
		mutationBatches.capture(
			event.message.content.flatMap((item) => (item.type === "toolCall" ? [{ id: item.id, name: item.name }] : [])),
		);
	});
	pi.on("tool_execution_start", (event) => mutationBatches.started(event.toolCallId));
	// 嵌套调用在入队前发出 execution_start，参数校验和审批钩子才位于执行队列内。
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash" && event.toolName !== "powershell") return;
		const scope = await host.beginSessionMutation({
			cwd: remote?.workspace.cwd ?? ctx.cwd,
			sessionId: ctx.sessionManager.getSessionId(),
			trustedRemote: !!remote && ctx.isProjectTrusted(),
			...(ctx.signal && { signal: ctx.signal }),
		});
		if (scope) sessionMutations.set(event.toolCallId, scope);
	});
	pi.on("tool_result", async (event) => {
		const scope = sessionMutations.get(event.toolCallId);
		sessionMutations.delete(event.toolCallId);
		await scope?.finish();
	});
	pi.on("tool_execution_end", (event) => {
		mutationBatches.ended(event.toolCallId);
		// 校验后被其他钩子阻止或取消的调用没有 tool_result，不采纳文件变化。
		sessionMutations.get(event.toolCallId)?.dispose();
		sessionMutations.delete(event.toolCallId);
	});
	pi.on("session_shutdown", (event, ctx) => {
		if (event.reason === "reload") {
			for (const [key, owner] of observationHosts) {
				const observations = owner.sessionObservations(ctx.sessionManager.getSessionId());
				if (observations.length) pi.appendEntry(key, createPersistedObservationState(observations));
			}
		}
		mutationBatches.dispose();
		for (const scope of sessionMutations.values()) scope.dispose();
		sessionMutations.clear();
		grep.dispose();
		for (const owner of observationHosts.values()) owner.dispose();
	});
}
