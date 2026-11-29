import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { FilesystemPathAccess } from "../../filesystem/contracts/access.ts";
import type { RemoteFileTools } from "../../ssh/transport/file-tools.ts";
import type { LspFileOperations } from "../../lsp/file-operations.ts";
import { buildSkillFilesystemAccess } from "../../skill-context/resources.ts";
import { SkillBranchState } from "../../skill-context/state.ts";
import { FileToolsConfigProvider } from "../config.ts";
import type { FileToolsHostOpenOptions } from "../runtime/host.ts";
import { FILE_TOOLS_OBSERVATION_STATE } from "../runtime/session-observation-state.ts";
import { fileToolsClosed, isFailed, operationAborted, type ToolOutcome } from "../shared/result.ts";
import type { FileCall, FileOutcome } from "./calls.ts";
import { LocalFileTools, WorkspaceFileTools, type FileMutation } from "./local-tools.ts";

type FileEndpoint = LocalFileTools | RemoteFileTools;

export function bindFileWorkspace(routes: {
	host: WorkspaceFileTools | RemoteFileTools;
	localSkills?: LocalFileTools | undefined;
	resolveCall(ctx: ExtensionContext, input: { path?: string | readonly string[] }): ToolOutcome<{ host: FileEndpoint; pathAccess: FilesystemPathAccess }>;
}) {
	const { host, localSkills } = routes;
	const local = host instanceof WorkspaceFileTools;
	const configProvider = new FileToolsConfigProvider();
	let disposed = false;
	const observations: [string, FileEndpoint][] = [[FILE_TOOLS_OBSERVATION_STATE, host]];
	if (localSkills) observations.push([`${FILE_TOOLS_OBSERVATION_STATE}.skills`, localSkills]);

	async function withConfig<T>(ctx: ExtensionContext, target: FileEndpoint, sessionId: string, signal: AbortSignal | undefined,
		run: (options: FileToolsHostOpenOptions & { trustedRemote: boolean }) => Promise<ToolOutcome<T>>): Promise<ToolOutcome<T>> {
		const { cwd } = ctx;
		const trustedRemote = !(target instanceof LocalFileTools) && ctx.isProjectTrusted();
		const config = await configProvider.load(local ? cwd : undefined);
		if (disposed) return fileToolsClosed();
		if (signal?.aborted) return operationAborted();
		if (isFailed(config)) return config;
		return run({ cwd, sessionId, config, trustedRemote, ...(signal && { signal }) });
	}

	return {
		observations, batches: host.batches,
		async execute<C extends FileCall>(ctx: ExtensionContext, call: C, signal?: AbortSignal, mutation?: FileMutation): Promise<FileOutcome<C>> {
			if (signal?.aborted) return operationAborted();
			const route = routes.resolveCall(ctx, call[1]);
			if (isFailed(route)) return route;
			return withConfig(ctx, route.host, ctx.sessionManager.getSessionId(), signal,
				options => route.host.execute(call, { ...options, pathAccess: route.pathAccess }, mutation));
		},
		async beginMutation(id: string, ctx: ExtensionContext) {
			const sessionId = ctx.sessionManager.getSessionId();
			if (ctx.signal?.aborted || !host.mayTrackMutation(sessionId)) return;
			await withConfig(ctx, host, sessionId, ctx.signal, options => host.beginMutation(id, options));
		},
		endMutation: host.endMutation.bind(host),
		async dispose() {
			disposed = true;
			configProvider.dispose();
			await Promise.all(observations.map(([, owner]) => owner.dispose()));
		},
	};
}

export type FileWorkspace = ReturnType<typeof bindFileWorkspace>;

export function localFileWorkspace(lsp: LspFileOperations): FileWorkspace {
	const host = new WorkspaceFileTools(lsp);
	const branch = new SkillBranchState();
	return bindFileWorkspace({
		host,
		resolveCall: ctx => ({ host, pathAccess: buildSkillFilesystemAccess(branch.read(ctx.sessionManager)) }),
	});
}
