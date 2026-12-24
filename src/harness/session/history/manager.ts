import { getCurrentSystemMessage, uuidv7, type TextContent, type ImageContent, type Usage, type Message } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, fstatSync, ftruncateSync, mkdirSync, openSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { normalizePath, resolvePath, getDefaultSessionDirPath } from "../../platform/storage/agent-paths.ts";
import { loadSessionFile, type SessionData } from "./jsonl.ts";
import { buildSessionProjection, buildContextEntries } from "./projection.ts";
import type { CustomMessage, BashExecutionMessage } from "./messages.ts";
import { CURRENT_SESSION_VERSION } from "./types.ts";
import type {
	SessionEntry, SessionHeader, CompactionEntry, BranchSummaryEntry, ContextEdit, ContextEditEntry,
	CustomEntry, CustomMessageEntry, LabelEntry, ModelChangeEntry, SessionInfoEntry, SessionMessageEntry,
	SessionProjection, ThinkingLevelChangeEntry, UsageEntry,
} from "./types.ts";

function generateId(existing: { has(id: string): boolean }, batch?: ReadonlySet<string>): string {
	let id: string;
	do { id = randomUUID().slice(0, 8); } while (existing.has(id) || batch?.has(id));
	return id;
}

type SessionFile =
	| { state: "new"; path?: string; data?: SessionData }
	| { state: "empty"; path: string; data?: never }
	| { state: "ready" | "unterminated"; path: string; data: SessionData };

export class SessionManager {
	private readonly header: Readonly<SessionHeader>;
	private readonly sessionFile: string;
	private readonly sessionDir: string;
	private readonly cwd: string;
	private readonly entries: SessionEntry[];
	private readonly byId = new Map<string, SessionEntry>();
	private readonly labelsById = new Map<string, LabelEntry>();
	private fileState: SessionFile["state"];
	private leafId: string | null = null;

	private constructor(cwd: string, customSessionDir?: string, file: SessionFile = { state: "new" }) {
		this.cwd = resolvePath(cwd);
		this.sessionDir = customSessionDir ? normalizePath(customSessionDir) : getDefaultSessionDirPath(this.cwd);
		const timestamp = new Date().toISOString();
		this.fileState = file.state;
		this.header = file.state === "new" || file.state === "empty"
			? { type: "session", version: CURRENT_SESSION_VERSION, timestamp, ...file.data?.header, id: uuidv7(), cwd: this.cwd }
			: file.data.header;
		this.sessionFile = file.path ?? join(this.sessionDir, `${timestamp.replace(/[:.]/g, "-")}_${this.header.id}.jsonl`);
		this.entries = file.data?.entries ?? [];
		for (const entry of this.entries) this.index(entry);
	}

	private writeInitialFile(): void {
		const file = this.sessionFile;
		mkdirSync(dirname(file), { recursive: true });
		const empty = this.fileState === "empty";
		const fd = openSync(file, empty ? "r+" : "wx", 0o600);
		try {
			if (empty && fstatSync(fd).size) throw new Error(`会话文件已被修改：${file}`);
			try {
				writeFileSync(fd, `${JSON.stringify(this.header)}\n`);
				for (const entry of this.entries) writeFileSync(fd, `${JSON.stringify(entry)}\n`);
			} catch (error) {
				if (empty) ftruncateSync(fd, 0);
				else unlinkSync(file);
				throw error;
			}
		} finally {
			closeSync(fd);
		}
		this.fileState = "ready";
	}

	getCwd(): string {
		return this.cwd;
	}

	getSessionDir(): string {
		return this.sessionDir;
	}

	getSessionId(): string {
		return this.header.id;
	}

	get persistedFile(): string | undefined {
		return this.fileState === "new" ? undefined : this.sessionFile;
	}

	getSessionFile(): string {
		return this.sessionFile;
	}

	private persistEntries(entries: SessionEntry[]): void {
		if (this.fileState === "new" || this.fileState === "empty") {
			const hasConversation = entries.some(e => e.type === "message" && (e.message.role === "user" || e.message.role === "assistant"));
			if (this.fileState === "empty" || hasConversation) this.writeInitialFile();
			return;
		}
		const lines = entries.map(entry => JSON.stringify(entry)).join("\n");
		appendFileSync(this.sessionFile, `${this.fileState === "unterminated" ? "\n" : ""}${lines}\n`);
		this.fileState = "ready";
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

	private appendBatch(entries: SessionEntry[]): void {
		this.entries.push(...entries);
		try {
			this.persistEntries(entries);
		} catch (error) {
			this.entries.length -= entries.length;
			throw error;
		}
		for (const entry of entries) this.index(entry);
	}

	private append<T extends SessionEntry>(entry: T): T {
		this.appendBatch([entry]);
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

	appendCompaction(result: Pick<CompactionEntry, "summary" | "firstKeptEntryId" | "tokensBefore" | "details" | "usage">): CompactionEntry {
		const base = this.entryBase();
		const systemMessage = getCurrentSystemMessage(this.buildSessionProjection().messages);
		return this.append({
			type: "compaction", ...base, ...result, fromHook: false,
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
		return this.entries.findLast(entry => entry.type === "session_info")?.name?.trim() || undefined;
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

	appendContextEdits(edits: ContextEdit[]): ContextEditEntry[] {
		const ids = new Set<string>();
		const timestamp = new Date().toISOString();
		const entries: ContextEditEntry[] = [];
		for (const { targetId, replacement } of edits) {
			const id = generateId(this.byId, ids);
			ids.add(id);
			const parentId = entries.at(-1)?.id ?? this.leafId;
			entries.push({ type: "context_edit", id, parentId, timestamp, targetId, replacement });
		}
		this.appendBatch(entries);
		return entries;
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

	appendLabelChange(targetId: string, label: string): LabelEntry {
		if (!this.byId.has(targetId)) throw new Error(`Entry ${targetId} not found`);
		return this.append({ type: "label", ...this.entryBase(), targetId, label });
	}

	getBranch(fromId?: string, sinceId?: string): SessionEntry[] {
		const path: SessionEntry[] = [];
		const startId = fromId ?? this.leafId;
		let current = startId ? this.byId.get(startId) : undefined;
		while (current) {
			path.push(current);
			if (current.id === sinceId) break;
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

	getHeader(): Readonly<SessionHeader> {
		return this.header;
	}

	getEntryCount(): number {
		return this.byId.size;
	}

	getEntries(): SessionEntry[] {
		return this.entries.slice();
	}

	branch(leafId: string | null): void {
		if (leafId !== null && !this.byId.has(leafId)) throw new Error(`Entry ${leafId} not found`);
		this.leafId = leafId;
	}

	/** 在新分支上按原顺序替换暂停结果。原分支不变，复制的标签和上下文编辑跟随新条目。 */
	async replayToolResults(tail: SessionEntry[], replacements: Map<string, string>, replace: (callId: string) => Promise<string>) {
		const ids = new Map<string, string>();
		for (const entry of tail) {
			const callId = replacements.get(entry.id);
			if (callId !== undefined) {
				ids.set(entry.id, await replace(callId));
				continue;
			}
			// 用量按整个会话统计，原分支已记账。回放不产生新的请求或工具费用。
			if (entry.type === "usage") continue;
			const copy = { ...entry, id: generateId(this.byId), parentId: this.leafId };
			if (copy.type === "message" && copy.message.role === "toolResult" && copy.message.usage) {
				const { usage: _usage, ...message } = copy.message;
				copy.message = message;
			}
			if (copy.type === "label" || copy.type === "context_edit") copy.targetId = ids.get(copy.targetId) ?? copy.targetId;
			ids.set(entry.id, this.append(copy).id);
		}
	}

	branchWithSummary(parentId: string | null, result: Pick<BranchSummaryEntry, "summary" | "details" | "usage">): BranchSummaryEntry {
		if (parentId !== null && !this.byId.has(parentId)) throw new Error(`Entry ${parentId} not found`);
		return this.append({ type: "branch_summary", ...this.entryBase(parentId), fromId: this.leafId ?? "root",
			...result, fromHook: false });
	}

	private branchEntries(leafId: string): SessionEntry[] {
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
		return entries;
	}

	fork(leafId: string | null): SessionManager {
		const entries = leafId === null ? [] : this.branchEntries(leafId);
		const header = { ...this.header, version: CURRENT_SESSION_VERSION, timestamp: new Date().toISOString(), parentSession: this.sessionFile };
		const manager = new SessionManager(this.cwd, this.sessionDir, { state: "new", data: { header, entries } });
		manager.persistEntries(entries);
		return manager;
	}

	static create(cwd: string, sessionDir?: string): SessionManager {
		return new SessionManager(cwd, sessionDir);
	}

	static open(path: string, sessionDir?: string, cwdOverride?: string): SessionManager {
		const resolvedPath = resolvePath(path);
		const loaded = loadSessionFile(resolvedPath);
		const cwd = cwdOverride ?? (typeof loaded?.data.header.cwd === "string" ? loaded.data.header.cwd : process.cwd());
		if (loaded) return new SessionManager(cwd, sessionDir, loaded);
		const info = statSync(resolvedPath, { throwIfNoEntry: false });
		if (info?.size) throw new Error(`Session file is not a valid pi session: ${resolvedPath}`);
		return new SessionManager(cwd, sessionDir, { path: resolvedPath, state: info ? "empty" : "new" });
	}

	static forkFrom(sourcePath: string, targetCwd: string, sessionDir?: string): SessionManager {
		const resolvedSourcePath = resolvePath(sourcePath);
		const loaded = loadSessionFile(resolvedSourcePath);
		if (!loaded) throw new Error(`Cannot fork: source session file is empty or invalid: ${resolvedSourcePath}`);
		const { header, entries } = loaded.data;
		return SessionManager.fromEntries(targetCwd, {
			header: { ...header, parentSession: resolvedSourcePath, timestamp: new Date().toISOString() }, entries,
		}, sessionDir);
	}

	/** 导入和跨工作区复制都创建新文件，保留来源条目身份。 */
	static fromEntries(cwd: string, source: SessionData, sessionDir?: string): SessionManager {
		const manager = new SessionManager(cwd, sessionDir, { state: "new", data: { header: source.header, entries: source.entries.slice() } });
		manager.writeInitialFile();
		return manager;
	}
}
