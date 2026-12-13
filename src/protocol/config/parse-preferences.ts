import { compile } from "@earendil-works/pi-schema";
import schema from "../../../agent/schemas/gui.schema.json" with { type: "json" };
import { parseConfigObject } from "../../harness/config/jsonc.ts";
import { mergeConfigValues } from "../../harness/config/values.ts";
import type { GuiConfigDocument, GuiConfigDraft, GuiPreferences } from "./preferences.ts";

const validator = compile(schema);

export function parseGuiConfig({ path, defaults }: Pick<GuiConfigDocument, "path" | "defaults">, content: string): GuiConfigDraft {
	const document = { path, defaults, content };
	const { value, syntaxErrors, schemaErrors } = parseConfigObject(content, validator);
	const first = syntaxErrors[0];
	if (first) return { ...document, state: "error", message: `gui.jsonc: ${first.error} (offset ${first.offset})` };
	if (!value) return { ...document, state: "error", message: "gui.jsonc: /: must be object" };
	if (schemaErrors.length) return { ...document, state: "error", message: `gui.jsonc: ${schemaErrors.map((issue) => `${issue.path || "/"}: ${issue.message}`).join("\n")}` };
	const { $schema: _schema, ...merged } = mergeConfigValues(defaults, value) as GuiPreferences & { $schema?: string };
	return { ...document, state: "ready", value: merged };
}
