import type { TitlePresentation } from "./auto-title/session.ts";
import type { WorkspaceModels } from "../models/workspace-models.ts";
import type { createAssistantPerformanceTracker } from "../observability/message-performance/tracker.ts";
import type { Agent } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai/compat";
import type { SessionManager } from "./history/manager.ts";
import type { CacheWarmer } from "../models/requests/cache-warmer.ts";
import type { SessionModelConfig } from "../models/config/session-config.ts";
import type { WorkspaceSettings } from "./settings/workspace.ts";
import type { WorkspaceToolBindings } from "./tools/execution.ts";
import type { WorkspaceResources } from "../context/resources/catalog.ts";
import type { SessionStartEvent } from "./events.ts";

export interface SessionConfig {
	title: TitlePresentation;
	mcp: import("./tools/mcp.ts").McpPresentation;
	workspaceMcp: import("../tools/mcp/workspace.ts").WorkspaceMcp;
	discoverResources(): Promise<string[]>;
	resources: WorkspaceResources;
	reloadResources(): Promise<void>;
	presentation: import("./observers.ts").SessionPresentation | undefined;
	tools: WorkspaceToolBindings;
	agent: Agent;
	cwd: string;
	settingsManager: WorkspaceSettings;
	modelRuntime: WorkspaceModels;
	modelConfig: SessionModelConfig;
	cacheWarmer: CacheWarmer;
	sessionManager: SessionManager;
	initialActiveToolNames: string[];
	performance: ReturnType<typeof createAssistantPerformanceTracker>;
	sessionStartEvent: SessionStartEvent;
}

export interface PromptOptions {
	expandPromptTemplates?: boolean;
	images?: ImageContent[];
	streamingBehavior?: "steer" | "followUp";
	source?: "interactive" | "internal";
}
