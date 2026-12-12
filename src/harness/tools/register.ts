import type { ConstrainedSamplingConfig } from "@earendil-works/pi-ai";
import type { AgentToolResult, AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";
import type { GateContext } from "../session/tools/context.ts";
import type { ToolMetadata } from "./discovery/directory.ts";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { TObject } from "typebox";
import { createPrepareArguments, type RepairOptions, type ToolArguments } from "./repair/repair.ts";
import type { RepairObservation } from "./repair/types.ts";
import type { TelemetryService } from "../observability/telemetry/service.ts";
import type { ToolTelemetry } from "../observability/telemetry/types.ts";

const PREFERRED_STRICT_SAMPLING = {
	type: "json_schema",
	strict: "prefer",
} satisfies ConstrainedSamplingConfig;

export type ToolTelemetrySink = Pick<TelemetryService, "registerTool" | "prepared">;

export function observeRepairs(telemetry?: ToolTelemetrySink) {
	return telemetry ? (event: RepairObservation) => {
		// 遥测失败不能阻断工具调用。
		try { telemetry.prepared(event); } catch {}
	} : undefined;
}

export type WorkspaceTool<T extends TObject, D> = Omit<AgentTool<T, D>, "execute"> & ToolMetadata & {
	execute(id: string, args: ToolArguments<T>, signal: AbortSignal | undefined, update: AgentToolUpdateCallback<D> | undefined, ctx: GateContext): Promise<AgentToolResult<D>>;
};

function toolPreparation<T extends TObject, D>(tool: Pick<AgentTool<T>, "name" | "parameters" | "constrainedSampling">,
	projectors: ToolTelemetry<ToolArguments<T>, D>, repair?: RepairOptions, telemetry?: ToolTelemetrySink) {
	telemetry?.registerTool(tool.name, projectors);
	return { constrainedSampling: tool.constrainedSampling ?? PREFERRED_STRICT_SAMPLING,
		prepareArguments: createPrepareArguments(tool.name, tool.parameters, repair, observeRepairs(telemetry)) };
}

export function workspaceRegistrar(add: <T extends TObject, D>(tool: WorkspaceTool<T, D>) => void, telemetry?: ToolTelemetrySink) {
	return function register<T extends TObject, D = unknown>({ tool, repair, telemetry: projectors }: {
		tool: WorkspaceTool<T, D>; repair?: RepairOptions; telemetry: ToolTelemetry<ToolArguments<T>, D>;
	}) { add({ ...tool, ...toolPreparation(tool, projectors, repair, telemetry) }); };
}

export type AddWorkspaceTool = Parameters<typeof workspaceRegistrar>[0];
