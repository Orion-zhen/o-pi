import { getCurrentSystemMessage, uuidv7, type TextContent, type ImageContent, type Usage, type Message } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, fstatSync, ftruncateSync, mkdirSync, openSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { normalizePath, pathsEqual, resolvePath, getDefaultSessionDirPath } from "./paths.ts";
import { findMostRecentSession, migrateSessionEntries, loadSessionFile, getSessionHeaderCwd, readSessionHeaderForDiscovery, sessionCwdMatches } from "./jsonl.ts";
import { buildSessionProjection, buildContextEntries } from "./projection.ts";
import type { CustomMessage, BashExecutionMessage } from "./messages.ts";
import { CURRENT_SESSION_VERSION } from "./types.ts";
import type {
	SessionEntry, FileEntry, NewSessionOptions, SessionHeader, CompactionEntry, BranchSummaryEntry, ContextEditEntry,
	CustomEntry, CustomMessageEntry, LabelEntry, ModelChangeEntry, SessionContext, SessionInfoEntry, SessionMessageEntry,
	SessionProjection, SessionTreeNode, ThinkingLevelChangeEntry, UsageEntry,
} from "./types.ts";

function createSessionId(): string {
	return uuidv7();
}

function assertValidSessionId(id: string): void {
	if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(id)) {
		throw new Error(
			"Session id must be non-empty, contain only alphanumeric characters, '-', '_', and '.', and start and end with an alphanumeric character",
		);
	}
}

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
	private customSessionDir: string | undefined;
	private cwd: string;
	private persist: boolean;
	private needsSeparator = false;
	private flushed = false;
	private existingEmpty = false;
	private fileEntries: FileEntry[] = [];
	private byId: Map<string, SessionEntry> = new Map();
	private labelsById = new Map<string, { label: string; labelTimestamp: string }>();
	private leafId: string | null = null;

	private constructor(
		cwd: string,
		customSessionDir: string | undefined,
		persist: boolean,
	) {
		this.cwd = resolvePath(cwd);
		const defaultSessionDir = getDefaultSessionDirPath(this.cwd);

		this.customSessionDir =
			customSessionDir && !pathsEqual(customSessionDir, defaultSessionDir)
				? normalizePath(customSessionDir)
				: undefined;
		this.sessionDir = persist ? (this.customSessionDir ?? defaultSessionDir) : "";
		this.persist = persist;
	}

	setSessionFile(file: string): void {
		const path = resolvePath(file);
		this.attachFile(path, loadSessionFile(path));
	}

	private attachFile(path: string, { entries, needsSeparator }: ReturnType<typeof loadSessionFile>): void {
		if (entries.length) {
			this._loadEntries(entries);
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

	newSession(options?: NewSessionOptions): string | undefined {
		if (options?.id !== undefined) {
			assertValidSessionId(options.id);
		}
		this.sessionId = options?.id ?? createSessionId();
		const timestamp = new Date().toISOString();
		const header: SessionHeader = {
			type: "session",
			version: CURRENT_SESSION_VERSION,
			id: this.sessionId,
			timestamp,
			cwd: this.cwd,
			...(options?.parentSession !== undefined && { parentSession: options.parentSession }),
		};
		this.fileEntries = [header];
		this.byId.clear();
		this.labelsById.clear();
		this.leafId = null;
		this.needsSeparator = false;
		this.flushed = false;
		this.existingEmpty = false;

		if (this.persist) {
			const fileTimestamp = timestamp.replace(/[:.]/g, "-");
			this.sessionFile = join(this.getSessionDir(), `${fileTimestamp}_${this.sessionId}.jsonl`);
		}
		return this.sessionFile;
	}

	private _loadEntries(entries: FileEntry[], options?: NewSessionOptions): void {
		const header = entries.find((e) => e.type === "session");

		if (header) {
			this.fileEntries = entries;
			this.sessionId = header.id;

			migrateSessionEntries(this.fileEntries);
		} else {
			this.newSession(options);
			this.fileEntries = this.fileEntries.concat(entries);
		}

		this._buildIndex();
	}

	private _buildIndex(): void {
		this.byId.clear();
		this.labelsById.clear();
		this.leafId = null;
		for (const entry of this.fileEntries) {
			if (entry.type === "session") continue;
			this.byId.set(entry.id, entry);
			this.leafId = entry.id;
			if (entry.type === "label") this.indexLabel(entry);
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

	isPersisted(): boolean {
		return this.persist;
	}

	getCwd(): string {
		return this.cwd;
	}

	getSessionDir(): string {
		return this.sessionDir;
	}

	getCustomSessionDir(): string | undefined {
		return this.customSessionDir;
	}

	usesDefaultSessionDir(): boolean {
		return this.customSessionDir === undefined;
	}

	getSessionId(): string {
		return this.sessionId;
	}

	getSessionFile(): string | undefined {
		return this.sessionFile;
	}

	private _hasConversation(): boolean {
		return this.fileEntries.some(
			(e) => e.type === "message" && (e.message.role === "user" || e.message.role === "assistant"),
		);
	}

	_persist(entry: SessionEntry): void {
		if (!this.persist || !this.sessionFile) return;

		if (!this.flushed) {
			if (!this.existingEmpty && !this._hasConversation()) return;
			this.writeInitialFile(this.sessionFile);
			this.flushed = true;
		} else {
			appendFileSync(this.sessionFile, `${this.needsSeparator ? "\n" : ""}${JSON.stringify(entry)}\n`);
			this.needsSeparator = false;
		}
	}

	private _appendEntry(entry: SessionEntry): void {
		const previousLeafId = this.leafId;
		this.fileEntries.push(entry);
		this.byId.set(entry.id, entry);
		this.leafId = entry.id;
		try {
			this._persist(entry);
		} catch (error) {
			this.fileEntries.pop();
			this.byId.delete(entry.id);
			this.leafId = previousLeafId;
			throw error;
		}
	}

	appendMessage(message: Message | CustomMessage | BashExecutionMessage): string {
		const entry: SessionMessageEntry = {
			type: "message",
			id: generateId(this.byId),
			parentId: this.leafId,
			timestamp: new Date().toISOString(),
			message,
		};
		this._appendEntry(entry);
		return entry.id;
	}

	appendThinkingLevelChange(thinkingLevel: string): string {
		const entry: ThinkingLevelChangeEntry = {
			type: "thinking_level_change",
			id: generateId(this.byId),
			parentId: this.leafId,
			timestamp: new Date().toISOString(),
			thinkingLevel,
		};
		this._appendEntry(entry);
		return entry.id;
	}

	appendModelChange(provider: string, modelId: string): string {
		const entry: ModelChangeEntry = {
			type: "model_change",
			id: generateId(this.byId),
			parentId: this.leafId,
			timestamp: new Date().toISOString(),
			provider,
			modelId,
		};
		this._appendEntry(entry);
		return entry.id;
	}

	appendUsage(kind: string, provider: string, model: string, usage: Usage, note?: string): UsageEntry {
		const entry: UsageEntry = {
			type: "usage",
			id: generateId(this.byId),
			parentId: this.leafId,
			timestamp: new Date().toISOString(),
			kind,
			provider,
			model,
			usage,
			...(note ? { note } : {}),
		};
		this._appendEntry(entry);
		return entry;
	}

	appendCompaction<T = unknown>(
		summary: string,
		firstKeptEntryId: string | null,
		tokensBefore: number,
		details?: T,
		fromHook?: boolean,
		usage?: Usage,
	): string {
		const timestamp = new Date().toISOString();
		const systemMessage = getCurrentSystemMessage(this.buildSessionProjection().messages);
		const id = generateId(this.byId);
		const entry: CompactionEntry<T> = {
			type: "compaction",
			id,
			parentId: this.leafId,
			timestamp,
			summary,
			firstKeptEntryId: firstKeptEntryId ?? id,
			tokensBefore,
			...(details !== undefined && { details }),
			...(usage && { usage }),
			...(fromHook !== undefined && { fromHook }),
			...(systemMessage ? { systemMessage: { ...systemMessage, timestamp: new Date(timestamp).getTime() } } : {}),
		};
		this._appendEntry(entry);
		return entry.id;
	}

	appendCustomEntry(customType: string, data?: unknown): string {
		const entry: CustomEntry = {
			type: "custom",
			customType,
			data,
			id: generateId(this.byId),
			parentId: this.leafId,
			timestamp: new Date().toISOString(),
		};
		this._appendEntry(entry);
		return entry.id;
	}

	appendSessionInfo(name: string): string {
		const sanitizedName = name.replace(/[\r\n]+/g, " ").trim();
		const entry: SessionInfoEntry = {
			type: "session_info",
			id: generateId(this.byId),
			parentId: this.leafId,
			timestamp: new Date().toISOString(),
			name: sanitizedName,
		};
		this._appendEntry(entry);
		return entry.id;
	}

	getSessionName(): string | undefined {
		for (let i = this.fileEntries.length - 1; i >= 0; i--) {
			const entry = this.fileEntries[i];
			if (entry?.type === "session_info") {
				return entry.name?.trim() || undefined;
			}
		}
		return undefined;
	}

	appendCustomMessageEntry<T = unknown>(
		customType: string,
		content: string | (TextContent | ImageContent)[],
		display: boolean,
		details?: T,
	): string {
		const entry: CustomMessageEntry<T> = {
			type: "custom_message",
			customType,
			content,
			display,
			...(details !== undefined && { details }),
			id: generateId(this.byId),
			parentId: this.leafId,
			timestamp: new Date().toISOString(),
		};
		this._appendEntry(entry);
		return entry.id;
	}

	appendContextEdit(targetId: string, replacement: ContextEditEntry["replacement"]): string {
		if (
			replacement !== null &&
			(typeof replacement !== "object" ||
				!("content" in replacement) ||
				(typeof replacement.content !== "string" && !Array.isArray(replacement.content)))
		) {
			throw new Error("Context edit replacement must be null or contain string/array content");
		}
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
		const entry: ContextEditEntry = {
			type: "context_edit",
			id: generateId(this.byId),
			parentId: this.leafId,
			timestamp: new Date().toISOString(),
			targetId,
			replacement: normalizedReplacement,
		};
		this._appendEntry(entry);
		return entry.id;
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

	getChildren(parentId: string): SessionEntry[] {
		const children: SessionEntry[] = [];
		for (const entry of this.byId.values()) {
			if (entry.parentId === parentId) {
				children.push(entry);
			}
		}
		return children;
	}

	private indexLabel({ targetId, label, timestamp }: LabelEntry): void {
		if (label) this.labelsById.set(targetId, { label, labelTimestamp: timestamp });
		else this.labelsById.delete(targetId);
	}

	getLabel(id: string): string | undefined {
		return this.labelsById.get(id)?.label;
	}

	appendLabelChange(targetId: string, label: string | undefined): string {
		if (!this.byId.has(targetId)) {
			throw new Error(`Entry ${targetId} not found`);
		}
		const entry: LabelEntry = {
			type: "label",
			id: generateId(this.byId),
			parentId: this.leafId,
			timestamp: new Date().toISOString(),
			targetId,
			label,
		};
		this._appendEntry(entry);
		this.indexLabel(entry);
		return entry.id;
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
		return buildContextEntries(this.getEntries(), this.leafId, this.byId);
	}

	buildSessionProjection(): SessionProjection {
		return buildSessionProjection(this.getEntries(), this.leafId, this.byId);
	}

	buildSessionContext(): SessionContext {
		const { messages, thinkingLevel, model } = this.buildSessionProjection();
		return { messages, thinkingLevel, model };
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

	getTree(): SessionTreeNode[] {
		const entries = this.getEntries();
		const nodeMap = new Map<string, SessionTreeNode>();
		const roots: SessionTreeNode[] = [];

		for (const entry of entries) {
			nodeMap.set(entry.id, { entry, children: [], ...this.labelsById.get(entry.id) });
		}

		for (const node of nodeMap.values()) {
			const entry = node.entry;
			if (entry.parentId === null || entry.parentId === entry.id) {
				roots.push(node);
			} else {
				const parent = nodeMap.get(entry.parentId);
				if (parent) {
					parent.children.push(node);
				} else {
					roots.push(node);
				}
			}
		}

		for (const node of nodeMap.values()) {
			node.children.sort((a, b) => Date.parse(a.entry.timestamp) - Date.parse(b.entry.timestamp));
		}

		return roots;
	}

	branch(branchFromId: string): void {
		if (!this.byId.has(branchFromId)) {
			throw new Error(`Entry ${branchFromId} not found`);
		}
		this.leafId = branchFromId;
	}

	resetLeaf(): void {
		this.leafId = null;
	}

	branchWithSummary(
		branchFromId: string | null,
		summary: string,
		details?: unknown,
		fromHook?: boolean,
		usage?: Usage,
	): string {
		if (branchFromId !== null && !this.byId.has(branchFromId)) {
			throw new Error(`Entry ${branchFromId} not found`);
		}
		const fromId = this.leafId ?? "root";
		const entry: BranchSummaryEntry = {
			type: "branch_summary",
			id: generateId(this.byId),
			parentId: branchFromId,
			timestamp: new Date().toISOString(),
			fromId,
			summary,
			...(details !== undefined && { details }),
			...(usage && { usage }),
			...(fromHook !== undefined && { fromHook }),
		};
		this._appendEntry(entry);
		return entry.id;
	}

	createBranchedSession(leafId: string): string | undefined {
		const previousSessionFile = this.sessionFile;
		const path = this.getBranch(leafId);
		if (path.length === 0) {
			throw new Error(`Entry ${leafId} not found`);
		}

		const pathWithoutLabels: SessionEntry[] = [];
		const replacementByLabelId = new Map<string, string>();
		const pendingLabelIds: string[] = [];
		let pathParentId: string | null = null;
		for (const entry of path) {
			if (entry.type === "label") {
				pendingLabelIds.push(entry.id);
				continue;
			}
			for (const labelId of pendingLabelIds) {
				replacementByLabelId.set(labelId, entry.id);
			}
			pendingLabelIds.length = 0;
			pathWithoutLabels.push(
				entry.type === "compaction"
					? {
							...entry,
							parentId: pathParentId,
							firstKeptEntryId:
								entry.firstKeptEntryId === entry.id
									? entry.id
									: (replacementByLabelId.get(entry.firstKeptEntryId) ?? entry.firstKeptEntryId),
						}
					: { ...entry, parentId: pathParentId },
			);
			pathParentId = entry.id;
		}

		const newSessionId = createSessionId();
		const timestamp = new Date().toISOString();
		const fileTimestamp = timestamp.replace(/[:.]/g, "-");
		const newSessionFile = join(this.getSessionDir(), `${fileTimestamp}_${newSessionId}.jsonl`);

		const header: SessionHeader = {
			...this.getHeader(),
			type: "session",
			version: CURRENT_SESSION_VERSION,
			id: newSessionId,
			timestamp,
			cwd: this.cwd,
			...(previousSessionFile && { parentSession: previousSessionFile }),
		};

		const pathEntryIds = new Set(pathWithoutLabels.map((e) => e.id));
		const labelEntries: LabelEntry[] = [];
		let parentId = pathParentId;
		for (const [targetId, { label, labelTimestamp: timestamp }] of this.labelsById) {
			if (!pathEntryIds.has(targetId)) continue;
			const id = generateId(pathEntryIds);
			labelEntries.push({ type: "label", id, parentId, timestamp, targetId, label });
			pathEntryIds.add(id);
			parentId = id;
		}
		this.fileEntries = [header, ...pathWithoutLabels, ...labelEntries];
		this.sessionId = newSessionId;
		this.sessionFile = this.persist ? newSessionFile : undefined;
		this._buildIndex();
		this.existingEmpty = false;
		this.needsSeparator = false;
		this.flushed = false;
		if (this.sessionFile && this._hasConversation()) {
			this.writeInitialFile(this.sessionFile);
			this.flushed = true;
		}
		return this.sessionFile;
	}

	static create(cwd: string, sessionDir?: string, options?: NewSessionOptions): SessionManager {
		const manager = new SessionManager(cwd, sessionDir, true);
		manager.newSession(options);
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

	static continueRecent(cwd: string, sessionDir?: string): SessionManager {
		const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDirPath(cwd);
		const filterCwd = sessionDir !== undefined && !pathsEqual(dir, getDefaultSessionDirPath(cwd));
		const mostRecent = findMostRecentSession(dir, filterCwd ? cwd : undefined);
		if (mostRecent) {
			return SessionManager.open(mostRecent, sessionDir, cwd);
		}
		return SessionManager.create(cwd, sessionDir);
	}

	static inMemory(cwd: string = process.cwd(), options?: NewSessionOptions, entries?: FileEntry[]): SessionManager {
		const manager = new SessionManager(cwd, undefined, false);
		if (entries?.length) manager._loadEntries(entries, options);
		else manager.newSession(options);
		return manager;
	}

	static forkFrom(
		sourcePath: string,
		targetCwd: string,
		sessionDir?: string,
		options?: NewSessionOptions,
	): SessionManager {
		const resolvedSourcePath = resolvePath(sourcePath);
		const resolvedTargetCwd = resolvePath(targetCwd);
		const { entries } = loadSessionFile(resolvedSourcePath);
		const header = entries[0];
		if (header?.type !== "session") throw new Error(`Cannot fork: source session file is empty or invalid: ${resolvedSourcePath}`);
		const manager = SessionManager.create(resolvedTargetCwd, sessionDir, options);
		manager.copyEntries({ ...header, parentSession: resolvedSourcePath, timestamp: new Date().toISOString() }, entries.slice(1));
		return manager;
	}

	/** 导入和跨工作区复制都创建新文件，保留来源条目身份。 */
	copyEntries(header: SessionHeader, entries: FileEntry[]): void {
		const file = this.sessionFile;
		if (!file || this.flushed) throw new Error("复制目标必须是新会话。");
		this._loadEntries([{ ...header, id: this.sessionId, cwd: this.cwd }, ...entries]);
		this.writeInitialFile(file);
		this.flushed = true;
	}

	static findById(cwd: string, id: string, sessionDir?: string): string | undefined {
		const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDirPath(cwd);
		const filterCwd = sessionDir !== undefined && !pathsEqual(dir, getDefaultSessionDirPath(cwd));
		const resolvedCwd = resolvePath(cwd);

		try {
			for (const file of readdirSync(dir)) {
				if (!file.endsWith(".jsonl")) continue;
				const path = join(dir, file);
				const header = readSessionHeaderForDiscovery(path);
				if (header?.id !== id) continue;
				if (filterCwd && !sessionCwdMatches(getSessionHeaderCwd(header), resolvedCwd)) continue;
				return path;
			}
		} catch {
			// 精确发现与目录扫描一样跳过不可读的目录。
		}
		return undefined;
	}
}
