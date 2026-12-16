import type { LspStdioTransport, LspTcpTransport } from "../harness/workspace/lsp/types.ts";

export interface LspServerInfo {
	id: string;
	languages: string[];
	transport: (LspStdioTransport & { executable: string | null }) | LspTcpTransport;
}

export interface LspServers {
	path: string;
	servers: LspServerInfo[];
}
