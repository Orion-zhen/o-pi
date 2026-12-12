import type { TitlePresentation } from "./auto-title/session.ts";
import type { WorkspaceModels } from "../models/workspace-models.ts";
import type { createAssistantPerformanceTracker } from "../observability/message-performance/tracker.ts";
import type { Agent } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { SessionManager } from "./history/manager.ts";
import type { CacheWarmer } from "../models/requests/cache-warmer.ts";
import type { SessionModelConfig } from "../models/config/session-config.ts";
import type { WorkspaceSettings } from "./settings/workspace.ts";
import type { HarnessWorkspace } from "./workspace.ts";
import type { Attention } from "../integrations/attention.ts";
import type { UsageService } from "../models/usage/service.ts";
import type { UsageSnapshot } from "../models/usage/types.ts";
import type { SessionUI } from "./tools/context.ts";
import type { SessionApprovalStore } from "../tools/approval/rules/store.ts";
import type { ApprovalPresenter } from "../tools/approval/session.ts";
import type { ObserveSubagent } from "../tools/subagent/types.ts";
import type { ParentApproval } from "../tools/subagent/process/channel.ts";
import type { InitialSelection } from "../models/selection/session.ts";
import type { TelemetryService } from "../observability/telemetry/service.ts";
import type { WorkspaceResources } from "../context/resources/catalog.ts";
import type { SessionStartEvent } from "./events.ts";

export type SessionHost = {
	kind: "interactive";
	ui: SessionUI;
	title: TitlePresentation;
	observeSubagent: ObserveSubagent;
	approval: ApprovalPresenter | undefined;
	store: SessionApprovalStore;
	resourceWarnings(warnings: string[]): void;
	attention(value: Attention): void;
	usage(value: UsageSnapshot | "aborted"): void;
	usageService: UsageService;
} | {
	kind: "subagent";
	ui: SessionUI;
	tools: string[];
	parentApproval: ParentApproval | undefined;
	profilePrompt?: string;
	selection: InitialSelection;
};

export interface SessionConfig {
	host: SessionHost;
	signal: AbortSignal;
	workspace: HarnessWorkspace;
	telemetry: TelemetryService;
	mcp: import("./tools/mcp.ts").McpPresentation;
	discoverResources(): Promise<string[]>;
	resources: WorkspaceResources;
	reloadResources(): Promise<void>;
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
