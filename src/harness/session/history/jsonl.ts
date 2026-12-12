import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { CompactionEntry, FileEntry, SessionHeader } from "./types.ts";
import { CURRENT_SESSION_VERSION } from "./types.ts";
import { normalizePath } from "../../platform/storage/agent-paths.ts";

function migrateV1ToV2(entries: FileEntry[]): void {
	let index = 0;
	let prevId: string | null = null;

	for (const entry of entries) {
		if (entry.type === "session") {
			entry.version = 2;
			continue;
		}

		// v1 没有条目 ID。按原顺序定位，重开后追加条目的父引用仍然有效。
		index++;
		if (!entry.id) {
			entry.id = `legacy-${index}`;
			entry.parentId = prevId;
		}
		prevId = entry.id;

		if (entry.type === "compaction") {
			const comp = entry as CompactionEntry & { firstKeptEntryIndex?: number };
			if (typeof comp.firstKeptEntryIndex === "number") {
				const targetEntry = entries[comp.firstKeptEntryIndex];
				if (targetEntry && targetEntry.type !== "session") {
					comp.firstKeptEntryId = targetEntry.id;
				}
				delete comp.firstKeptEntryIndex;
			}
		}
	}
}

function migrateV2ToV3(entries: FileEntry[]): void {
	for (const entry of entries) {
		if (entry.type === "session") {
			entry.version = 3;
			continue;
		}

		if (entry.type === "message") {
			const message: { role: string } = entry.message;
			if (message?.role === "hookMessage") {
				message.role = "custom";
			}
		}
	}
}

export function migrateSessionEntries(entries: FileEntry[]): void {
	const header = entries.find((e) => e.type === "session");
	const version = header?.version ?? 1;

	if (version >= CURRENT_SESSION_VERSION) return;

	if (version < 2) migrateV1ToV2(entries);
	if (version < 3) migrateV2ToV3(entries);
}

export function parseSessionEntries(content: string): FileEntry[] {
	const entries: FileEntry[] = [];
	const lines = content.trim().split("\n");

	for (const line of lines) {
		const entry = parseSessionEntryLine(line);
		if (entry) entries.push(entry);
	}

	return entries;
}

const SESSION_READ_BUFFER_SIZE = 1024 * 1024;

export function parseSessionEntryLine(line: string): FileEntry | null {
	if (!line.trim()) return null;
	try {
		const entry: FileEntry | null = JSON.parse(line);
		return entry && typeof entry.type === "string" ? entry : null;
	} catch {
		return null;
	}
}

export function loadSessionFile(filePath: string) {
	const resolvedFilePath = normalizePath(filePath);
	if (!existsSync(resolvedFilePath)) return { entries: [], needsSeparator: false };

	const entries: FileEntry[] = [];
	let pending = "";
	const fd = openSync(resolvedFilePath, "r");
	try {
		const decoder = new StringDecoder("utf8");
		const buffer = Buffer.allocUnsafe(SESSION_READ_BUFFER_SIZE);

		while (true) {
			const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
			if (bytesRead === 0) break;

			const text = decoder.write(buffer.subarray(0, bytesRead));

			let lineStart = 0;
			let newlineIndex = text.indexOf("\n", lineStart);
			while (newlineIndex !== -1) {
				const entry = parseSessionEntryLine(pending + text.slice(lineStart, newlineIndex));
				if (entry) entries.push(entry);
				pending = "";
				lineStart = newlineIndex + 1;
				newlineIndex = text.indexOf("\n", lineStart);
			}
			pending += text.slice(lineStart);
		}

		pending += decoder.end();
		const finalEntry = parseSessionEntryLine(pending);
		if (finalEntry) entries.push(finalEntry);
	} finally {
		closeSync(fd);
	}

	const header = entries[0];
	return { entries: header?.type === "session" && typeof header.id === "string" ? entries : [], needsSeparator: pending.length !== 0 };
}

export function getSessionHeaderCwd(header: SessionHeader): string | undefined {
	const cwd = (header as { cwd?: unknown }).cwd;
	return typeof cwd === "string" ? cwd : undefined;
}
