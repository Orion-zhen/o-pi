import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { hostSite } from "../../workspace/site.ts";
import type { LspFileOperations } from "../../lsp/file-operations.ts";
import { FileToolsConfigProvider } from "../config.ts";
import { FILE_TOOLS_OBSERVATION_STATE } from "../runtime/session-observation-state.ts";
import { fileToolsClosed, isFailed, operationAborted, type ToolOutcome } from "../shared/result.ts";
import type { FileCall, FileOutcome } from "./calls.ts";
import { WorkspaceFileTools, type FileMutation } from "./local-tools.ts";
import { FileRoutes, type FileEndpoint } from "./routes.ts";
import type { FileToolsHostOpenOptions } from "../runtime/host.ts";

export function bindFileWorkspace(routes: FileRoutes) {
	const { workspace, personal } = routes;
	const { host } = workspace;
	const configProvider = new FileToolsConfigProvider();
	let disposed = false;
	const observations: [string, FileEndpoint][] = [[FILE_TOOLS_OBSERVATION_STATE, host]];
	if (personal && personal.host !== host) observations.push([`${FILE_TOOLS_OBSERVATION_STATE}.skills`, personal.host]);

	async function withConfig<T>(ctx: ExtensionContext, target: FileEndpoint, cwd: string, signal: AbortSignal | undefined,
		run: (options: FileToolsHostOpenOptions) => Promise<ToolOutcome<T>>): Promise<ToolOutcome<T>> {
		const sessionId = ctx.sessionManager.getSessionId();
		const config = await configProvider.load(target === host ? workspace.location.configProject(ctx) : undefined);
		if (disposed) return fileToolsClosed();
		if (signal?.aborted) return operationAborted();
		if (isFailed(config)) return config;
		return run({ cwd, sessionId, config, ...(signal && { signal }) });
	}

	return {
		observations, batches: host.batches, inspect: routes.inspect.bind(routes),
		async execute<C extends FileCall>(ctx: ExtensionContext, call: C, signal?: AbortSignal, mutation?: FileMutation): Promise<FileOutcome<C>> {
			if (signal?.aborted) return operationAborted();
			const route = routes.resolveCall(ctx, call);
			if (isFailed(route)) return route;
			return withConfig(ctx, route.host, route.cwd, signal, options => route.host.execute(call, { ...options, pathAccess: route.pathAccess }, mutation));
		},
		async beginMutation(id: string, ctx: ExtensionContext) {
			if (ctx.signal?.aborted || !host.mayTrackMutation(ctx.sessionManager.getSessionId())) return;
			await withConfig(ctx, host, workspace.location.cwd(ctx), ctx.signal, options => host.beginMutation(id, options));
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

export function localFileRoutes(lsp: LspFileOperations) {
	const site = { host: new WorkspaceFileTools(lsp), location: hostSite };
	return new FileRoutes(site, site);
}
