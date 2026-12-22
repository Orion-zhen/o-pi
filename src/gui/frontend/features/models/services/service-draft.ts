import { equalConfigValues } from "../../../../../harness/config/values.ts";
import { parseModelsDocument, type ConfigPath, type ModelsDocument } from "../../../../../harness/models/config/document.ts";
import { formatIssues, type createModelsValidator } from "../../../../../harness/models/config/validation.ts";
import type { ModelsConfig } from "../../../../../harness/models/config/schema.ts";
import { comparableModelsDocument } from "./settings-view.ts";

export type ChangeConfig = (path: ConfigPath, value: unknown) => void;

export function parseServiceDraft(content: string, validate: ReturnType<typeof createModelsValidator>) {
	let document: ModelsDocument;
	try { document = parseModelsDocument(content); }
	catch (error) {
		return { value: undefined, document: undefined, issues: [], error: error instanceof Error ? error.message : String(error) };
	}
	const { value, issues } = validate(document);
	return { value, document, issues, error: formatIssues(issues) };
}

export function serviceDraftChanged(before: ModelsConfig | undefined, after: ModelsConfig | undefined): boolean {
	return before === undefined || after === undefined
		|| !equalConfigValues(comparableModelsDocument(before), comparableModelsDocument(after));
}
