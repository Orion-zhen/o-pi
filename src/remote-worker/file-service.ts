import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { lspReport } from "../harness/workspace/lsp/report.ts";
import { LspManager } from "../harness/workspace/lsp/manager/manager.ts";
import type { LspConfigResult } from "../harness/workspace/lsp/types.ts";
import { WorkspaceFileTools } from "../harness/tools/files/workspace/local-tools.ts";
import type { FileServiceRequest } from "../harness/workspace/remote/protocol.ts";
import { stopProcessGroup } from "./process-group.ts";
import type { Reply } from "./reply.ts";

export function workspaceFiles(root: string) {
	let session: ReturnType<typeof open> | undefined;
	const languageServers = new Set<ChildProcessWithoutNullStreams>();
	function trackGroup(child: ChildProcessWithoutNullStreams) {
		languageServers.add(child);
		child.once("exit", () => {
			languageServers.delete(child);
			stopProcessGroup(child);
		});
	}

	function open(config: LspConfigResult) {
		const lsp = new LspManager({ config: async () => config, trackGroup });
		return {
			host: new WorkspaceFileTools(lsp), lsp,
			reload(next: LspConfigResult) { config = next; return lsp.reload(); },
		};
	}

	async function handle(request: FileServiceRequest, signal: AbortSignal, { json, record }: Reply) {
		if (request[0] === "open") {
			if (session) throw new Error("File service is already open");
			session = open(request[1]);
			return;
		}
		if (!session) throw new Error("File service is not open");
		const { host, lsp } = session;
		switch (request[0]) {
			case "close":
				session = undefined;
				host.dispose();
				return lsp.reload();
			case "call": {
				const [, call, config, pathAccess, mutationId] = request;
				const mutation = mutationId === null ? undefined : { id: mutationId, onUpdate: record };
				return json(await host.execute(call, { cwd: root, config, signal, pathAccess }, mutation));
			}
			case "observations": return json(host.sessionObservations());
			case "restore": return host.restoreSession(request[1]);
			case "begin-mutation": return host.mayTrackMutation() && host.beginMutation(request[1], { cwd: root, config: request[2], signal });
			case "end-mutation": return host.endMutation(request[1], request[2]);
			case "batch": return host.batches.capture(request[1]);
			case "ended": return host.batches.ended(request[1]);
			case "lsp-report": return json(await lspReport(lsp, root, request[1]));
			case "lsp-reload": return session.reload(request[1]);
		}
		request satisfies never;
		throw new Error("Unknown file service request");
	}

	function dispose() {
		session?.host.dispose();
		for (const child of languageServers) stopProcessGroup(child);
	}
	return { handle, dispose };
}
