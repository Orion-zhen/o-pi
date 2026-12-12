import type { TitlePresentation } from "../../auto-title/session.ts";
import type { WorkspaceModels } from "../../model-services/workspace-models.ts";
import type { createAssistantPerformanceTracker } from "../../message-performance/tracker.ts";
import type { Agent, AgentEvent, AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai/compat";
import type { CompactionResult } from "./compaction/compact.ts";
import type { SessionManager } from "../../session/manager.ts";
import type { ScopedModel } from "../../model-services/scope.ts";
import type { SessionEntry } from "../../session/types.ts";
import type { CacheWarmer } from "../cache-warmer.ts";

import type { SessionModelConfig } from "../../model-services/session-config.ts";
import type { WorkspaceSettings } from "../settings.ts";
import type { WorkspaceToolBindings } from "./workspace-tools.ts";

import type { WorkspaceResources } from "../../project-resources/catalog.ts";

export interface SessionStartEvent {
	type: "session_start";
	reason: "startup" | "reload" | "new" | "resume" | "fork";
	previousSessionFile?: string;
}

export interface SessionConfig {
	title: TitlePresentation;
	mcp: import("./mcp.ts").McpPresentation;
	workspaceMcp: import("../../workspace/mcp.ts").WorkspaceMcp;
	projectSkills: import("../../skill-context/types.ts").ProjectSkillIndex | undefined;
	discoverResources(warn: (message: string) => void): Promise<void>;
	resources: WorkspaceResources; reloadResources(): Promise<void>;
	presentation: import("./bindings.ts").SessionPresentation | undefined;
	tools: WorkspaceToolBindings;
	agent: Agent; cwd: string; settingsManager: WorkspaceSettings; modelRuntime: WorkspaceModels; modelConfig: SessionModelConfig;
	scopedModels: ScopedModel[]; cacheWarmer: CacheWarmer; sessionManager: SessionManager; initialActiveToolNames: string[];
	performance: ReturnType<typeof createAssistantPerformanceTracker>; sessionStartEvent: SessionStartEvent;
}

type WithParentToolCallId<E> = E extends {
	type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end";
}
	? E & { parentToolCallId?: string }
	: E;

export type AgentSessionEvent =
	| WithParentToolCallId<Exclude<AgentEvent, { type: "agent_end" }>>
	| {
			type: "agent_end";
			messages: AgentMessage[];
			willRetry: boolean;
	  }
	| { type: "agent_settled"; aborted: boolean }
	| {
			type: "queue_update";
			steering: readonly string[];
			followUp: readonly string[];
	  }
	| { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" }
	| { type: "entry_appended"; entry: SessionEntry }
	| { type: "session_info_changed"; name: string | undefined }
	| { type: "thinking_level_changed"; level: ThinkingLevel }
	| {
			type: "compaction_end";
			reason: "manual" | "threshold" | "overflow";
			result: CompactionResult | undefined;
			aborted: boolean;
			willRetry: boolean;
			errorMessage?: string;
	  }
	| { type: "auto_retry_start"; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
	| { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
	| {
			type: "summarization_retry_scheduled";
			attempt: number;
			maxAttempts: number;
			delayMs: number;
			errorMessage: string;
	  }
	| { type: "summarization_retry_attempt_start"; source: "branchSummary" }
	| {
			type: "summarization_retry_attempt_start";
			source: "compaction";
			reason: "manual" | "threshold" | "overflow";
	  }
	| { type: "summarization_retry_finished" }
	| { type: "bash_execution_update"; id?: string; delta: string };

export type AgentSessionEventListener = (event: AgentSessionEvent) => void;

export interface PromptOptions {
	expandPromptTemplates?: boolean;
	images?: ImageContent[];
	streamingBehavior?: "steer" | "followUp";
	source?: "interactive" | "rpc" | "extension";
}

