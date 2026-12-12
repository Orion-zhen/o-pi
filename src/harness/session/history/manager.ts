import { getCurrentSystemMessage, uuidv7, type TextContent, type ImageContent, type Usage, type Message } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, fstatSync, ftruncateSync, mkdirSync, openSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { normalizePath, resolvePath, getDefaultSessionDirPath } from "../../platform/storage/agent-paths.ts";
import { migrateSessionEntries, loadSessionFile, getSessionHeaderCwd } from "./jsonl.ts";
import { buildSessionProjection, buildContextEntries } from "./projection.ts";
import type { CustomMessage, BashExecutionMessage } from "./messages.ts";
import { CURRENT_SESSION_VERSION } from "./types.ts";
import type {
	SessionEntry, FileEntry, SessionHeader, CompactionEntry, BranchSummaryEntry, ContextEditEntry,
	CustomEntry, CustomMessageEntry, LabelEntry, ModelChangeEntry, SessionInfoEntry, SessionMessageEntry,
	SessionProjection, ThinkingLevelChangeEntry, UsageEntry,
} from "./types.ts";

function generateId(byId: { has(id: string): boolean }): string {
	for (let i = 0; i < 100; i++) {
		const id = randomUUID().slice(0, 8);
		if (!byId.has(id)) return id;
	}

	return randomUUID();
}

export class SessionManager {
	private sessionId = "";
	private sessionFile: string | undefined;
	private sessionDir: string;
	private cwd: string;
	private persist: boolean;
	private needsSeparator = false;
	private flushed = false;
	private existingEmpty = false;
	private fileEntries: FileEntry[] = [];
	private byId: Map<string, SessionEntry> = new Map();
	private labelsById = new Map<string, LabelEntry>();
	private leafId: string | null = null;

	private constructor(
		cwd: string,
		customSessionDir: string | undefined,
		persist: boolean,
	) {
		this.cwd = resolvePath(cwd);
		this.sessionDir = persist ? (customSessionDir ? normalizePath(customSessionDir) : getDefaultSessionDirPath(this.cwd)) : "";
		this.persist = persist;
	}

	private attachFile(path: string, { entries, needsSeparator }: ReturnType<typeof loadSessionFile>): void {
		if (entries.length) {
			this.loadEntries(entries);
			this.flushed = true;
			this.needsSeparator = needsSeparator;
			this.existingEmpty = false;
		} else {
			const info = statSync(path, { throwIfNoEntry: false });
			if (info?.size) throw new Error(`Session file is not a valid pi session: ${path}`);
			this.newSession();
			this.existingEmpty = info !== undefined;
		}
		this.sessionFile = path;
	}

	newSession(options?: { parentSession: string }): void {
		this.startSession([], null, options?.parentSession);
	}

	private startSession(entries: SessionEntry[], source: SessionHeader | null, parentSession?: string) {
		this.sessionId = uuidv7();
		const timestamp = new Date().toISOString();
		const header: SessionHeader = {
			...source,
			type: "session",
			version: CURRENT_SESSION_VERSION,
			id: this.sessionId,
			timestamp,
			cwd: this.cwd,
			...(parentSession !== undefined && { parentSession }),
		};
		this.fileEntries = [header, ...entries];
		this.buildIndex();
		this.needsSeparator = false;
		this.flushed = false;
		this.existingEmpty = false;

		if (this.persist) {
			const fileTimestamp = timestamp.replace(/[:.]/g, "-");
			this.sessionFile = join(this.getSessionDir(), `${fileTimestamp}_${this.sessionId}.jsonl`);
		}
	}

	private loadEntries(entries: FileEntry[]): void {
		const header = entries.find((e) => e.type === "session");

		if (header) {
			this.fileEntries = entries;
			this.sessionId = header.id;

			migrateSessionEntries(this.fileEntries);
		} else {
			this.newSession();
			this.fileEntries = this.fileEntries.concat(entries);
		}

		this.buildIndex();
	}

	private buildIndex(): void {
		this.byId.clear();
		this.labelsById.clear();
		this.leafId = null;
		for (const entry of this.fileEntries) {
			if (entry.type === "session") continue;
			this.index(entry);
		}
	}

	private writeInitialFile(file: string): void {
		mkdirSync(dirname(file), { recursive: true });
		const fd = openSync(file, this.existingEmpty ? "r+" : "wx", 0o600);
		try {
			if (this.existingEmpty && fstatSync(fd).size) throw new Error(`会话文件已被修改：${file}`);
			try {
				for (const entry of this.fileEntries) writeFileSync(fd, `${JSON.stringify(entry)}\n`);
			} catch (error) {
				if (this.existingEmpty) ftruncateSync(fd, 0);
				else unlinkSync(file);
				throw error;
			}
		} finally {
			closeSync(fd);
		}
	}

	getCwd(): string {
		return this.cwd;
	}

	getSessionDir(): string {
		return this.sessionDir;
	}

	getSessionId(): string {
		return this.sessionId;
	}

	get persistedFile(): string | undefined {
		return this.flushed || this.existingEmpty ? this.sessionFile : undefined;
	}

	getSessionFile(): string | undefined {
		return this.sessionFile;
	}

	private hasConversation(): boolean {
		return this.fileEntries.some(
			(e) => e.type === "message" && (e.message.role === "user" || e.message.role === "assistant"),
		);
	}

	private persistEntry(entry: SessionEntry): void {
		if (!this.sessionFile) return;

		if (!this.flushed) {
			if (!this.existingEmpty && !this.hasConversation()) return;
			this.writeInitialFile(this.sessionFile);
			this.flushed = true;
		} else {
			appendFileSync(this.sessionFile, `${this.needsSeparator ? "\n" : ""}${JSON.stringify(entry)}\n`);
			this.needsSeparator = false;
		}
	}

	private index(entry: SessionEntry): void {
		this.byId.set(entry.id, entry);
		this.leafId = entry.id;
		if (entry.type !== "label") return;
		if (entry.label) this.labelsById.set(entry.targetId, entry);
		else this.labelsById.delete(entry.targetId);
	}

	private entryBase(parentId = this.leafId) {
		return { id: generateId(this.byId), parentId, timestamp: new Date().toISOString() };
	}

	private append<T extends SessionEntry>(entry: T): T {
		this.fileEntries.push(entry);
		try {
			this.persistEntry(entry);
		} catch (error) {
			this.fileEntries.pop();
			throw error;
		}
		this.index(entry);
		return entry;
	}

	appendMessage(message: Message | CustomMessage | BashExecutionMessage): SessionMessageEntry {
		return this.append({ type: "message", ...this.entryBase(), message });
	}

	appendThinkingLevelChange(thinkingLevel: string): ThinkingLevelChangeEntry {
		return this.append({ type: "thinking_level_change", ...this.entryBase(), thinkingLevel });
	}

	appendModelChange(provider: string, modelId: string): ModelChangeEntry {
		return this.append({ type: "model_change", ...this.entryBase(), provider, modelId });
	}

	appendUsage(kind: string, provider: string, model: string, usage: Usage, note?: string): UsageEntry {
		return this.append({ type: "usage", ...this.entryBase(), kind, provider, model, usage, ...(note && { note }) });
	}

	appendCompaction(result: Pick<CompactionEntry, "summary" | "tokensBefore" | "details" | "usage"> & {
		firstKeptEntryId: string | null;
	}): CompactionEntry {
		const base = this.entryBase();
		const systemMessage = getCurrentSystemMessage(this.buildSessionProjection().messages);
		return this.append({
			type: "compaction", ...base, ...result, fromHook: false,
			firstKeptEntryId: result.firstKeptEntryId ?? base.id,
			...(systemMessage && { systemMessage: { ...systemMessage, timestamp: Date.parse(base.timestamp) } }),
		});
	}

	appendCustomEntry(customType: string, data?: unknown): CustomEntry {
		return this.append({ type: "custom", ...this.entryBase(), customType, data });
	}

	appendSessionInfo(name: string): SessionInfoEntry {
		return this.append({ type: "session_info", ...this.entryBase(), name: name.replace(/[\r\n]+/g, " ").trim() });
	}

	getSessionName(): string | undefined {
		return this.fileEntries.findLast(entry => entry.type === "session_info")?.name?.trim() || undefined;
	}

	appendCustomMessageEntry<T = unknown>(
		customType: string,
		content: string | (TextContent | ImageContent)[],
		display: boolean,
		details?: T,
	): CustomMessageEntry<T> {
		return this.append({ type: "custom_message", ...this.entryBase(), customType, content, display,
			...(details !== undefined && { details }) });
	}

	appendContextEdit(targetId: string, replacement: ContextEditEntry["replacement"]): ContextEditEntry {
		const target = this.byId.get(targetId);
		if (!target) throw new Error(`Entry ${targetId} not found`);
		if (!this.getBranch().some((entry) => entry.id === targetId)) {
			throw new Error(`Entry ${targetId} is not on the active branch`);
		}
		const editable =
			target.type === "custom_message" ||
			(target.type === "message" &&
				(target.message.role === "user" ||
					target.message.role === "assistant" ||
					target.message.role === "toolResult"));
		if (!editable) throw new Error(`Entry ${targetId} does not contribute editable model content`);
		const targetRole = target.type === "message" ? target.message.role : "custom";
		const normalizedReplacement =
			replacement !== null &&
			(targetRole === "assistant" || targetRole === "toolResult") &&
			typeof replacement.content === "string"
				? { content: [{ type: "text" as const, text: replacement.content }] }
				: replacement;
		return this.append({ type: "context_edit", ...this.entryBase(), targetId, replacement: normalizedReplacement });
	}

	getLeafId(): string | null {
		return this.leafId;
	}

	getLeafEntry(): SessionEntry | undefined {
		return this.leafId ? this.byId.get(this.leafId) : undefined;
	}

	getEntry(id: string): SessionEntry | undefined {
		return this.byId.get(id);
	}

	getLabel(id: string): string | undefined {
		return this.labelsById.get(id)?.label;
	}

	appendLabelChange(targetId: string, label: string | undefined): LabelEntry {
		if (!this.byId.has(targetId)) throw new Error(`Entry ${targetId} not found`);
		return this.append({ type: "label", ...this.entryBase(), targetId, label });
	}

	getBranch(fromId?: string): SessionEntry[] {
		const path: SessionEntry[] = [];
		const startId = fromId ?? this.leafId;
		let current = startId ? this.byId.get(startId) : undefined;
		while (current) {
			path.push(current);
			current = current.parentId ? this.byId.get(current.parentId) : undefined;
		}
		path.reverse();
		return path;
	}

	buildContextEntries(): SessionEntry[] {
		return buildContextEntries(this.getBranch());
	}

	buildSessionProjection(): SessionProjection {
		return buildSessionProjection(this.getBranch());
	}

	getHeader(): SessionHeader | null {
		return this.fileEntries.find(e => e.type === "session") ?? null;
	}

	getEntryCount(): number {
		return this.byId.size;
	}

	getEntries(): SessionEntry[] {
		return this.fileEntries.filter((e): e is SessionEntry => e.type !== "session");
	}

	branch(leafId: string | null): void {
		if (leafId !== null && !this.byId.has(leafId)) throw new Error(`Entry ${leafId} not found`);
		this.leafId = leafId;
	}

	branchWithSummary(parentId: string | null, result: Pick<BranchSummaryEntry, "summary" | "details" | "usage">): BranchSummaryEntry {
		if (parentId !== null && !this.byId.has(parentId)) throw new Error(`Entry ${parentId} not found`);
		return this.append({ type: "branch_summary", ...this.entryBase(parentId), fromId: this.leafId ?? "root",
			...result, fromHook: false });
	}

	createBranchedSession(leafId: string): void {
		const path = this.getBranch(leafId);
		if (path.length === 0) {
			throw new Error(`Entry ${leafId} not found`);
		}

		const entries: SessionEntry[] = [];
		const replacementByLabelId = new Map<string, string>();
		const pendingLabelIds: string[] = [];
		let parentId: string | null = null;
		for (const entry of path) {
			if (entry.type === "label") {
				pendingLabelIds.push(entry.id);
				continue;
			}
			for (const labelId of pendingLabelIds) {
				replacementByLabelId.set(labelId, entry.id);
			}
			pendingLabelIds.length = 0;
			const copy = { ...entry, parentId };
			if (copy.type === "compaction") {
				// 压缩保留区从已删除的标签开始时，改为指向下一条实际记录。
				copy.firstKeptEntryId = replacementByLabelId.get(copy.firstKeptEntryId) ?? copy.firstKeptEntryId;
			}
			entries.push(copy);
			parentId = entry.id;
		}

		const pathEntryIds = new Set(entries.map(entry => entry.id));
		for (const [targetId, { label, timestamp }] of this.labelsById) {
			if (!pathEntryIds.has(targetId)) continue;
			const id = generateId(pathEntryIds);
			entries.push({ type: "label", id, parentId, timestamp, targetId, label });
			pathEntryIds.add(id);
			parentId = id;
		}
		this.startSession(entries, this.getHeader(), this.sessionFile);
		if (this.sessionFile && this.hasConversation()) {
			this.writeInitialFile(this.sessionFile);
			this.flushed = true;
		}
	}

	static create(cwd: string, sessionDir?: string): SessionManager {
		const manager = new SessionManager(cwd, sessionDir, true);
		manager.newSession();
		return manager;
	}

	static open(path: string, sessionDir?: string, cwdOverride?: string): SessionManager {
		const resolvedPath = resolvePath(path);
		const loaded = loadSessionFile(resolvedPath);
		const header = loaded.entries[0];
		const cwd = cwdOverride ?? (header?.type === "session" ? getSessionHeaderCwd(header) : undefined) ?? process.cwd();
		const manager = new SessionManager(cwd, sessionDir, true);
		manager.attachFile(resolvedPath, loaded);
		return manager;
	}

	static inMemory(cwd: string = process.cwd(), entries?: FileEntry[]): SessionManager {
		const manager = new SessionManager(cwd, undefined, false);
		if (entries?.length) manager.loadEntries(entries);
		else manager.newSession();
		return manager;
	}

	static forkFrom(
		sourcePath: string,
		targetCwd: string,
		sessionDir?: string,
	): SessionManager {
		const resolvedSourcePath = resolvePath(sourcePath);
		const resolvedTargetCwd = resolvePath(targetCwd);
		const { entries } = loadSessionFile(resolvedSourcePath);
		const header = entries[0];
		if (header?.type !== "session") throw new Error(`Cannot fork: source session file is empty or invalid: ${resolvedSourcePath}`);
		const manager = SessionManager.create(resolvedTargetCwd, sessionDir);
		manager.copyEntries({ ...header, parentSession: resolvedSourcePath, timestamp: new Date().toISOString() }, entries.slice(1));
		return manager;
	}

	/** 导入和跨工作区复制都创建新文件，保留来源条目身份。 */
	copyEntries(header: SessionHeader, entries: FileEntry[]): void {
		const file = this.sessionFile;
		if (!file || this.flushed) throw new Error("复制目标必须是新会话。");
		this.loadEntries([{ ...header, id: this.sessionId, cwd: this.cwd }, ...entries]);
		this.writeInitialFile(file);
		this.flushed = true;
	}
}
