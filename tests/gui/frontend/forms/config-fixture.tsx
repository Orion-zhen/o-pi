import { vi } from "vitest";
import { renderSettings } from "./settings-fixture.tsx";
import { McpSettings } from "../../../../src/gui/frontend/features/mcp/mcp-settings.tsx";
import { ModuleSettings } from "../../../../src/gui/frontend/features/modules/module-settings.tsx";
import type { ConfigCommand } from "../../../../src/gui/frontend/connection/connection.ts";
import type { ModelInfo } from "../../../../src/protocol/session-snapshot.ts";
import type { ClientQueryResults } from "../../../../src/protocol/queries.ts";
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../src/harness/config/loader.ts";
import type { AutoTitleConfig } from "../../../../src/harness/session/auto-title/config.ts";
import type { ModelPreferences } from "../../../../src/harness/models/config/preferences.ts";
import type { Notices } from "../../../../src/harness/session/settings/types.ts";
import type { ApprovalGateConfig } from "../../../../src/harness/tools/approval/types.ts";
import approvalGateSchema from "../../../../configs/schemas/approval-gate.schema.json" with { type: "json" };
import modelSchema from "../../../../configs/schemas/model.schema.json" with { type: "json" };
import subagentSchema from "../../../../configs/schemas/subagent.schema.json" with { type: "json" };
import autoTitleSchema from "../../../../configs/schemas/auto-title.schema.json" with { type: "json" };
import noticesSchema from "../../../../configs/schemas/notices.schema.json" with { type: "json" };
import webToolsSchema from "../../../../configs/schemas/web-tools.schema.json" with { type: "json" };

export const modules = {
	autoTitle: { title: "自动标题", schema: autoTitleSchema, defaults: readDefaultJsoncConfigSync<AutoTitleConfig>(CONFIG_DEFINITIONS.autoTitle) },
	approvalGate: { title: "权限审批", schema: approvalGateSchema, defaults: readDefaultJsoncConfigSync<ApprovalGateConfig>(CONFIG_DEFINITIONS.approvalGate) },
	model: { title: "模型偏好", schema: modelSchema, defaults: readDefaultJsoncConfigSync<ModelPreferences>(CONFIG_DEFINITIONS.model) },
	notices: { title: "消息通知", schema: noticesSchema, defaults: readDefaultJsoncConfigSync<Notices>(CONFIG_DEFINITIONS.notices) },
	subagent: {
		title: "子代理", schema: subagentSchema,
		defaults: readDefaultJsoncConfigSync<{ default_model: string | null; default_thinking_level: string | null }>(CONFIG_DEFINITIONS.subagent),
	},
	webTools: { title: "网络访问", schema: webToolsSchema, defaults: readDefaultJsoncConfigSync<Record<string, unknown>>(CONFIG_DEFINITIONS.webTools) },
};

type ModuleId = keyof typeof modules;
type Options = { models: ModelInfo[]; currentModel: ModelInfo | null };
export function moduleProps(id: ModuleId, content: string | null, send: ConfigCommand, options: Options = { models: [], currentModel: null }) {
	const { title, schema, defaults } = modules[id];
	const document: ClientQueryResults["moduleConfig"] = { path: CONFIG_DEFINITIONS[id].fileName, content, defaults: { ...defaults }, schema };
	return { id, title, query: vi.fn().mockResolvedValue(document), send, disabled: false, tools: [], ...options };
}

export async function renderModule(id: ModuleId, content: string | null, options?: Options) {
	const send = vi.fn<ConfigCommand>().mockResolvedValue(undefined);
	await renderSettings(<ModuleSettings {...moduleProps(id, content, send, options)} />);
	return send;
}

export function mcpForm(content: string | null, send: ConfigCommand) {
	const query = vi.fn().mockResolvedValue({ path: "mcp.json", content } satisfies ClientQueryResults["mcpConfig"]);
	return <McpSettings query={query} send={send} disabled={false} />;
}
