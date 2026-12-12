import type { ConstrainedSamplingConfig } from "@earendil-works/pi-ai";
import type { AgentTool, AgentToolResult, AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";
import type { GateContext } from "../session/tools/context.ts";
import type { ToolMetadata } from "./discovery/directory.ts";
import type { TObject } from "typebox";
import { createPrepareArguments, type RepairOptions, type ToolArguments } from "./repair/repair.ts";
import type { RepairObservation } from "./repair/types.ts";
import type { TelemetryService } from "../observability/telemetry/service.ts";
import type { ToolTelemetry } from "../observability/telemetry/types.ts";

const PREFERRED_STRICT_SAMPLING = {
	type: "json_schema",
	strict: "prefer",
} satisfies ConstrainedSamplingConfig;

type WorkspaceTool<T extends TObject, D> = Omit<AgentTool<T, D>, "execute"> & ToolMetadata & {
	execute(id: string, args: ToolArguments<T>, signal: AbortSignal | undefined, update: AgentToolUpdateCallback<D> | undefined, ctx: GateContext): Promise<AgentToolResult<D>>;
};

export function workspaceRegistrar(
	add: <T extends TObject, D>(tool: WorkspaceTool<T, D>) => void,
	telemetry: Pick<TelemetryService, "registerTool" | "prepared">,
) {
	function observe(event: RepairObservation) {
		// 遥测失败不能阻断工具调用。
		try { telemetry.prepared(event); } catch {}
	}
	return function register<T extends TObject, D = unknown>({ tool, repair, telemetry: projectors }: {
		tool: WorkspaceTool<T, D>; repair?: RepairOptions; telemetry: ToolTelemetry<ToolArguments<T>, D>;
	}) {
		telemetry.registerTool(tool.name, projectors);
		add({ ...tool, constrainedSampling: PREFERRED_STRICT_SAMPLING,
			prepareArguments: createPrepareArguments(tool.name, tool.parameters, repair, observe) });
	};
}

export type RegisterWorkspaceTool = ReturnType<typeof workspaceRegistrar>;
