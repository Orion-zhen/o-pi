import { parseJsonc } from "../../harness/workspace/config/jsonc.ts";
import schema from "../../../agent/schemas/gui.schema.json" with { type: "json" };
import { compile } from "@earendil-works/pi-schema";
import { mergeConfigValues } from "../../harness/workspace/config/values.ts";
import type { GuiConfigDocument, GuiConfigDraft, GuiPreferences } from "../../protocol/config/preferences.ts";

const validator = compile(schema);

export function readPreferenceSource({ path, defaults }: Pick<GuiConfigDocument, "path" | "defaults">, content: string): GuiConfigDraft {
	const document = { path, defaults, content };
	const { value, errors } = parseJsonc(content);
	const first = errors[0];
	if (first) return { ...document, state: "error", message: `gui.jsonc: ${first.error} (offset ${first.offset})` };
	const issues = validator.errors(value);
	if (issues.length) return { ...document, state: "error", message: `gui.jsonc: ${issues.map((issue) => `${issue.path || "/"}: ${issue.message}`).join("\n")}` };
	const { $schema: _schema, ...merged } = mergeConfigValues(defaults, value) as GuiPreferences & { $schema?: string };
	return { ...document, state: "ready", value: merged };
}
