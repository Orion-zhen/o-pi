import type { FileRef } from "../../../workspace/filesystem/contracts/path.ts";
import type { ReadStructureContext } from "./types.ts";

export interface ReadStructureSource {
	context(input: {
		readonly file: FileRef;
		readonly content: string;
		readonly startLine: number;
		readonly endLine: number;
		readonly partial: boolean;
		readonly signal: AbortSignal;
	}): Promise<ReadStructureContext | undefined>;
}

export interface ProcessedInlineImage {
	readonly data: string;
	readonly mimeType: string;
	readonly hints: readonly string[];
}

export type ProcessInlineImage = (bytes: Uint8Array, mimeType: string, signal: AbortSignal) => Promise<ProcessedInlineImage | undefined>;
