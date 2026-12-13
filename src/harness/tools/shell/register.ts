import type { ToolInfo } from "../discovery/directory.ts";
import { Type } from "typebox";

import type { RegisterWorkspaceTool } from "../register.ts";
import type { ShellName } from "./runtime/platform.ts";
import type { ShellCalls } from "./prepare.ts";
import { shellOutputSchema } from "./output/schema.ts";
import { shellTelemetry } from "./telemetry.ts";
import type { ShellToolDetails } from "./types.ts";

const shellParameters = Type.Object(
	{
		command: Type.String({ description: "Shell command." }),
		timeout: Type.Optional(
			Type.Number({
				description: "Seconds.",
				exclusiveMinimum: 0,
				maximum: 86_400,
			}),
		),
		workdir: Type.Optional(Type.String({ description: "Working directory; defaults to current workspace." })),
	},
	{ additionalProperties: false },
);

function shellMetadata(name: ShellName) {
	return {
		name, label: name,
		description: `Run commands in ${name}.`,
		promptGuidelines: [`Use ${name} only when no dedicated tool applies.`],
		parameters: shellParameters,
		outputSchema: shellOutputSchema,
	};
}

export function bindShellTools(registerTool: RegisterWorkspaceTool, shell: ShellCalls) {
	for (const name of ["bash", "powershell"] as const) {
		if (name === "powershell" && !shell.hasPowerShell) continue;
		registerTool<typeof shellParameters, ShellToolDetails | undefined>({
			tool: {
				...shellMetadata(name),
				executionMode: "sequential",
				async execute(toolCallId, params, signal, onUpdate, ctx) {
					const result = await shell.execute(name, params, ctx, {
						toolCallId,
						...(signal !== undefined ? { signal } : {}),
						...(onUpdate ? { onUpdate: (text) => onUpdate({ content: [{ type: "text", text }], details: undefined }) } : {}),
					});
					return {
						content: [{ type: "text", text: result.content }],
						details: result.details,
						structuredContent: result.structuredContent,
						isError: result.details.status !== "exited" || result.details.exit_code !== 0,
					};
				},
			},
			repair: { singleStringField: "command" },
			telemetry: shellTelemetry,
		});
	}
}

// 保留不可用项的展示信息，不为它创建本机执行器。
export const unavailablePowerShell: ToolInfo = {
	...shellMetadata("powershell"), exposure: "direct", unavailable: true,
};
