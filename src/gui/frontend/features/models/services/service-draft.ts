import { applyEdits, modify } from "jsonc-parser";
import { equalConfigValues } from "../../../../../harness/config/values.ts";
import { emptyModelsDocument, parseModelsDocument, type ConfigPath, type ModelsDocument } from "../../../../../harness/model-services/document.ts";
import type { ModelsConfig } from "../../../../../harness/model-services/schema.ts";
import { comparableModelsDocument } from "./settings-view.ts";

export type ChangeConfig = (path: ConfigPath, value: unknown) => void;
export type ChangeDraft = (update: (content: string) => string) => void;

export function editModelsDocument(content: string, path: ConfigPath, value: unknown): string {
	const source = content || emptyModelsDocument;
	return applyEdits(source, modify(source, path, value, { formattingOptions: { insertSpaces: false, tabSize: 4 } }));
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
