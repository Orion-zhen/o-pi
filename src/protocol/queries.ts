import { bool, int, lit, map, nul, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { LiveTool, SessionSnapshot } from "./session-snapshot.ts";
import type { UsageSnapshot } from "../harness/models/usage/types.ts";
import type { AgentFile } from "../harness/context/resources/agent-profile.ts";
import type { ShellApprovalDetails } from "./dialogs.ts";
import type { FilePreview, WorkspaceEntry, WorkspaceGit } from "./workspace.ts";
import type { GuiConfigDocument } from "./config/preferences.ts";
import type { ChatMessage, ToolResultView } from "./messages.ts";
import type { ModuleConfigDocument } from "./config/modules.ts";
import type { McpConfigDocument } from "./config/mcp.ts";
import type { LspServers } from "./lsp.ts";
import type { StorageGroup } from "./storage.ts";
import type { SessionSearchPage } from "./session-search.ts";
import type { ModelServicesDocument, ModelServiceCatalog, SessionProtocols } from "./config/model-services.ts";
import { moduleConfigId, requestId, sessionId, short } from "./schema.ts";

const globalQueries = [
	obj({ query: lit("storage") }),
	obj({ query: lit("searchSessions"), id: requestId, cwd: short, text: str({ pattern: "\\S", maxLength: 256 }) }),
	obj({ query: lit("continueSessionSearch"), id: requestId }),
	obj({ query: lit("moduleConfig"), id: moduleConfigId }),
	obj({ query: lit("searchApiKeyAvailable"), config: short }),
	obj({ query: lit("bashAvailable"), config: short }),
	obj({ query: lit("guiConfig") }),
	obj({ query: lit("mcpConfig") }),
	obj({ query: lit("sshConfig") }),
	obj({ query: lit("subagentProfiles") }),
	obj({ query: lit("modelServices") }),
	obj({ query: lit("directories"), path: short }),
] as const;
export type GlobalQuery = Static<typeof globalQueries[number]>;

const workspaceQueries = [
	obj({ query: lit("workspaceFiles"), cwd: short, path: short }),
	obj({ query: lit("workspaceGit"), cwd: short }),
	obj({ query: lit("workspaceBranch"), cwd: short }),
	obj({ query: lit("lspServers"), cwd: short }),
	obj({ query: lit("previewFile"), cwd: short, path: short }),
] as const;
export type WorkspaceQuery = Static<typeof workspaceQueries[number]>;

const catalogQuery = obj({ query: lit("modelServiceCatalog"), provider: short, draft: opt(map(unknown())) });
export type CatalogQuery = Static<typeof catalogQuery>;

const interactiveQueries = [
	catalogQuery,
	obj({ query: lit("modelServiceProtocols") }),
	obj({ query: lit("systemPrompt") }),
	obj({ query: lit("usage"), refresh: opt(bool()) }),
	obj({ query: lit("export"), format: oneOf(["jsonl", "html"]) }),
	obj({ query: lit("complete"), text: short }),
	obj({ query: lit("settingsFile") }),
	obj({ query: lit("lastReply") }),
] as const;
export type InteractiveQuery = Static<typeof interactiveQueries[number]>;

const sessionQueries = [
	...interactiveQueries,
	obj({ query: lit("image"), id: short }),
	obj({ query: lit("subagentTranscript"), runId: short, offset: int({ minimum: 0 }) }),
	obj({ query: lit("toolOutput"), id: short }),
] as const;
export type SessionQuery = Static<typeof sessionQueries[number]>;

const boundQueries = union([
	...sessionQueries,
	obj({ query: lit("approvalDetails"), id: short }),
	obj({ query: lit("files"), prefix: short }),
]);
export type BoundQuery = Static<typeof boundQueries>;
export const queryRequest = union([
	obj({ sessionId: nul(), value: union([...globalQueries, ...workspaceQueries]) }),
	obj({ sessionId, value: boundQueries }),
]);
export type QueryRequest = Static<typeof queryRequest>;
export type ClientQuery = QueryRequest["value"];

export interface ClientQueryResults {
	searchSessions: SessionSearchPage;
	continueSessionSearch: SessionSearchPage;
	storage: StorageGroup[];
	mcpConfig: McpConfigDocument;
	sshConfig: string | null;
	subagentProfiles: { files: AgentFile[]; warnings: string[] };
	modelServices: ModelServicesDocument;
	modelServiceCatalog: ModelServiceCatalog;
	modelServiceProtocols: SessionProtocols;
	moduleConfig: ModuleConfigDocument;
	searchApiKeyAvailable: boolean;
	bashAvailable: boolean;
	guiConfig: GuiConfigDocument;
	image: string;
	toolOutput: ToolResultView;
	subagentTranscript: { messages: ChatMessage[]; streamingMessage: AssistantMessage | null; liveTools: LiveTool[]; live: boolean; context: SessionSnapshot["context"] };
	approvalDetails: ShellApprovalDetails;
	directories: DirectoryListing;
	files: { label: string; value: string }[];
	workspaceFiles: WorkspaceEntry[];
	workspaceGit: WorkspaceGit | null;
	workspaceBranch: string | null;
	lspServers: LspServers;
	previewFile: FilePreview;
	complete: { value: string; label: string; description?: string }[];
	settingsFile: string | null;
	lastReply: string;
	systemPrompt: string;
	usage: UsageSnapshot | "aborted";
	export: { name: string; mimeType: string; content: string };
}
export type Query<T extends ClientQuery = BoundQuery> = <Q extends T>(query: Q) => Promise<ClientQueryResults[Q["query"]]>;

export interface DirectoryListing {
	path: string;
	parent: string;
	children: { name: string; path: string }[];
}
