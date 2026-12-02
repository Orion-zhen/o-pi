import type { ConstrainedSamplingConfig } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TObject } from "typebox";
import { createPrepareArguments, type RepairOptions, type ToolArguments } from "../tool-repair/repair.ts";
import type { RepairObservation } from "../tool-repair/types.ts";
import type { TelemetryService } from "../telemetry/service.ts";
import type { ToolTelemetry } from "../telemetry/types.ts";

const PREFERRED_STRICT_SAMPLING = {
	type: "json_schema",
	strict: "prefer",
} satisfies ConstrainedSamplingConfig;

interface RegisterToolOptions<TParams extends TObject, TDetails, TState> {
	tool: ToolDefinition<TParams, TDetails, TState> & { prepareArguments?: never };
	telemetry: ToolTelemetry<ToolArguments<TParams>, TDetails>;
	repair?: RepairOptions;
}

export type ToolTelemetrySink = Pick<TelemetryService, "registerTool" | "prepared">;

export function createToolRegistrar(pi: Pick<ExtensionAPI, "registerTool">, telemetry?: ToolTelemetrySink) {
	const observe = telemetry ? (event: RepairObservation) => {
		// 遥测失败不能阻断工具调用。
		try { telemetry.prepared(event); } catch {}
	} : undefined;
	return function registerTool<TParams extends TObject, TDetails = unknown, TState = unknown>(
		{ tool, repair, telemetry: projectors }: RegisterToolOptions<TParams, TDetails, TState>,
	): void {
		telemetry?.registerTool(tool.name, projectors);
		pi.registerTool({
			...tool,
			constrainedSampling: tool.constrainedSampling ?? PREFERRED_STRICT_SAMPLING,
			prepareArguments: createPrepareArguments(tool.name, tool.parameters, repair, observe),
		});
	};
}
