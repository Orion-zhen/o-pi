import { applyEdits, modify } from "jsonc-parser";
import { equalConfigValues } from "../../../../../harness/workspace/config/values.ts";
import { parseModelsDocument, type ConfigPath, type ModelsDocument } from "../../../../../harness/models/config/document.ts";
import type { ModelsConfig } from "../../../../../harness/models/config/schema.ts";
import { comparableModelsDocument } from "./settings-view.ts";

export type ChangeConfig = (path: ConfigPath, value: unknown) => void;
export type ChangeDraft = (update: (content: string) => string) => void;

export function editModelsDocument(content: string, path: ConfigPath, value: unknown): string {
	return applyEdits(content, modify(content, path, value, { formattingOptions: { insertSpaces: false, tabSize: 4 } }));
}

export function parseServiceDraft(content: string, validate: (document: ModelsDocument) => ModelsConfig) {
	let document: ModelsDocument | undefined;
	try {
		document = parseModelsDocument(content);
		return { value: validate(document), document, error: "" };
	} catch (error) {
		return { value: undefined, document, error: error instanceof Error ? error.message : String(error) };
	}
}

export function serviceDraftChanged(before: ModelsConfig | undefined, after: ModelsConfig | undefined): boolean {
	return before === undefined || after === undefined
		|| !equalConfigValues(comparableModelsDocument(before), comparableModelsDocument(after));
}
