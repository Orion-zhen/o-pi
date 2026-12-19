import { onTestFinished } from "vitest";
import type { DocumentSymbol } from "vscode-languageserver-protocol";
import { LocalFileTools } from "../../../../src/harness/tools/files/workspace/local-tools.ts";
import type { LspFileOperations } from "../../../../src/harness/workspace/lsp/file-operations.ts";
import { createManager, createProtocolServer, send, useTransportFixture } from "../../workspace/lsp/transport/fixtures.ts";
import { createGrepTestContext } from "./grep/fixtures.ts";

type ServerOptions = Parameters<typeof createProtocolServer>[1];
type Handler = NonNullable<ServerOptions["routes"]>[string];

export function reply(result: unknown): Handler {
	return (message, socket) => send(socket, { id: message.id, result });
}

export function useAnalysisFixture(symbol: DocumentSymbol, defaults: Pick<ServerOptions, "capabilities" | "routes"> = {}) {
	const { configFile, file, seed, useConfig } = createGrepTestContext();
	const transport = useTransportFixture(configFile);
	function open(lsp?: LspFileOperations) {
		const host = new LocalFileTools(lsp);
		onTestFinished(() => host.dispose());
		return { host, cwd: file() };
	}
	async function start(options: ServerOptions = {}, settings: Record<string, unknown> = {}) {
		const server = await createProtocolServer(transport, {
			capabilities: { documentSymbolProvider: true, referencesProvider: true, callHierarchyProvider: true, ...defaults.capabilities },
			...options,
			routes: {
				"textDocument/documentSymbol": reply([symbol]),
				"textDocument/references": reply([]),
				"textDocument/prepareCallHierarchy": reply(null),
				...defaults.routes,
				...options.routes,
			},
		});
		return { server, runtime: open(await createManager(transport, server, settings)) };
	}
	return { file, seed, useConfig, open, start };
}
