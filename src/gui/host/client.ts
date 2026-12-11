import { sdkManager } from "../../harness/runtime/sdk-session-store.ts";
import { SessionManager } from "../../harness/session/manager.ts";
import path from "node:path";
import { readLspServers } from "./workspace/lsp-servers.ts";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { GuiAction, GuiActionResult } from "../shared/protocol/actions.ts";
import type { GuiQuery, GuiQueryResults } from "../shared/protocol/queries.ts";
import { type SessionTarget } from "../shared/protocol/state.ts";
import { type GuiAttention } from "../shared/protocol/connection.ts";
import { type GuiHostEvent } from "../shared/protocol/events.ts";
import type { GuiDelivery } from "../shared/protocol/sync.ts";
import type { GuiHost } from "./host.ts";
import type { GuiSession } from "./session/session.ts";
import type { GuiExecution, SessionClient, WithSession } from "./session/execution.ts";
import { GuiChannel } from "./channel.ts";
import { readGuiConfig, saveGuiConfig } from "./config/preferences.ts";
import { readModuleConfig, saveModuleConfig } from "./config/module-config.ts";
import { CODEX_SPEED_ENTRY, getCodexSpeed } from "../../harness/codex-speed/state.ts";
import { resolveSearchApiKey } from "../../harness/web-tools/search-providers/api-key.ts";
import { readMcpConfig, saveMcpConfig } from "./config/mcp-config.ts";
import { readSshConfig, saveSshConfig } from "./config/ssh-config.ts";
import { readModelServices, saveModelServices } from "./config/model-services.ts";
import { listDirectories } from "./workspace/directories.ts";
import { completeWorkspacePaths } from "../../harness/filesystem/services/path-completion.ts";
import { canReferenceFile } from "../shared/file-reference.ts";
import { importSession } from "./session/files.ts";
import { directoryExists } from "../../harness/filesystem/platform/node/native-filesystem.ts";
import { listWorkspaceFiles, previewWorkspaceFile } from "./workspace/workspace-files.ts";
import type { RemoteWorkspace } from "../../harness/remote-workspaces/workspace.ts";
import { FileResources, RESOURCE_BLOCK } from "./workspace/file-resource.ts";
import { GuiStorage } from "./storage/service.ts";
import { SessionSearchTask } from "./catalog/search-task.ts";
import { readSessionPaths } from "./catalog/session-index.ts";
import { isRemoteLocation } from "../../harness/remote-workspaces/connections/target.ts";
import { createWorkspaceManager, openHistoryManager, withWorkspaceLocation, RemoteConnectionError, type TakeRemoteWorkspace } from "./workspace/location.ts";

interface SelectOptions {
	draftFrom?: string | undefined;
	takeRemote?: TakeRemoteWorkspace | undefined;
	withSession?: WithSession | undefined;
	selectedText?: string | undefined;
}

/** 每个连接独立导航。操作始终使用提交时的会话标识。 */
export class GuiClient {
	readonly id = randomUUID();
	private readonly resources = new FileResources(this.id);
	private readonly storage: GuiStorage;
	private readonly search: SessionSearchTask;
	private requireSelection(): GuiSession {
		if (!this.selected) throw new Error("请先选择有效会话。");
		return this.selected;
	}
	private resolveFileResource(token: string) {
		if (this.closed) throw new Error("客户端已断开。");
		const session = this.requireSelection();
		return { session, resource: this.resources.resolve(token, session.cwd) };
	}
	private async withRemoteResource<T>(session: GuiSession, read: (workspace: RemoteWorkspace) => Promise<T>) {
		return session.use(this.forSession(session), ({ remote }) => {
			if (!remote) throw new Error("当前会话不是远程工作区。");
			return read(remote);
		});
	}
	async openFileResource(token: string, signal: AbortSignal) {
		const { session, resource } = this.resolveFileResource(token);
		if (!isRemoteLocation(resource.cwd)) return resource;
		const stat = await this.withRemoteResource(session, ({ native }) => native.previewStat(resource.path, signal));
		return stat?.version === resource.version ? resource : null;
	}
	readResourceBlock(token: string, position: number, length: number, signal: AbortSignal) {
		const { session, resource } = this.resolveFileResource(token);
		if (!Number.isSafeInteger(position) || position < 0 || !Number.isInteger(length) || length <= 0 || length > RESOURCE_BLOCK || position + length > resource.size) throw new Error("无效远程预览区间。");
		return this.withRemoteResource(session, ({ native }) => native.readPreview(resource.path, resource.version, position, length, signal));
	}
	selected: GuiSession | undefined;
	allSessions = false;
	private listeners = new Set<(event: GuiHostEvent) => void>();
	private unsubscribe: (() => void) | undefined;
	private closed = false;
	private observing = true;
	private connection?: { refreshDialogs(): void; close(): void };
	private attention: GuiAttention | null = null;
	get focused(): boolean { return this.attention?.focused === true; }
	get notificationDestination(): string | null { return this.attention?.destination ?? null; }
	private navigation?: AbortController;
	private lifetime = new AbortController();
	private drafts = new Map<string, string>();
	private lastViewed = new Map<string, string>();
	private pendingSessions = new Map<string, GuiSession>();
	private creating?: { cwd: string; task: Promise<{ cancelled: boolean }> };

	constructor(readonly host: GuiHost) {
		this.storage = new GuiStorage(host);
		this.search = new SessionSearchTask(host.sessionSearch, (error) => this.reportError(error));
	}
	receiveHostEvent(event: GuiHostEvent): void {
		if (event.type === "sessionsDeleted") {
			for (const id of event.ids) this.drafts.delete(id);
			for (const [cwd, session] of this.pendingSessions) if (event.ids.includes(session.id)) this.pendingSessions.delete(cwd);
			for (const [cwd, id] of this.lastViewed) if (event.ids.includes(id)) this.lastViewed.delete(cwd);
		}
		this.emit(event);
	}
	private withPrivateDialog(event: GuiHostEvent): GuiHostEvent {
		if (event.type !== "dialogs") return event;
		const dialog = this.selected?.dialogs?.sudoFor(this.connection)?.dialog;
		return dialog ? { type: "dialogs", value: [dialog, ...event.value] } : event;
	}
	emit(event: GuiHostEvent): void { for (const listener of this.listeners) listener(this.withPrivateDialog(event)); }
	reportError(error: unknown): void { this.emit({ type: "feedback", message: error instanceof Error ? error.message : String(error), tone: "error" }); }
	subscribe(listener: (event: GuiHostEvent) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	replay(listener: (event: GuiHostEvent) => void): void {
		this.host.replay(listener);
		listener(this.selectionEvent());
		if (this.selected) this.selected.replay((event) => listener(this.withPrivateDialog(event)));
		else listener({ type: "snapshot", value: null });
	}
	connect(send: (delivery: GuiDelivery) => void, serverId?: string) {
		this.connection?.close();
		const channel = new GuiChannel(send);
		const receive = (event: GuiHostEvent) => channel.accept(event);
		const unsubscribe = this.subscribe(receive);
		const connection = {
			refreshDialogs: () => this.emit({ type: "dialogs", value: this.selected?.dialogs?.list() ?? [] }),
			close: () => {
				if (this.connection !== connection) return;
				delete this.connection;
				this.attention = null;
				unsubscribe();
				channel.close();
				this.selected?.dialogs?.sudoFor(connection)?.close();
			},
		};
		this.connection = connection;
		this.replay(receive);
		if (serverId !== undefined) channel.accept({ type: "client", id: this.id, serverId });
		return {
			attend: (value: GuiAttention) => { this.attention = value; },
			acknowledge: (id: number) => channel.acknowledge(id),
			close: connection.close,
		};
	}
	private selectionEvent(): Extract<GuiHostEvent, { type: "selected" }> {
		const session = this.selected;
		return { type: "selected", session: session ? { id: session.id, cwd: session.cwd, path: session.file } : null };
	}
	private unbind(): void { this.unsubscribe?.(); this.unsubscribe = undefined; }
	private bind(): void {
		this.unbind();
		if (this.observing && this.selected) {
			this.unsubscribe = this.selected.subscribe((event) => this.emit(event));
			this.selected.replay((event) => this.emit(event));
		}
	}
	private beginNavigation(): AbortSignal {
		if (this.closed) throw new Error("客户端已断开。");
		this.navigation?.abort();
		delete this.creating;
		this.navigation = new AbortController();
		return this.navigation.signal;
	}
	clearSelection(): void {
		this.navigation?.abort();
		delete this.creating;
		this.unbind();
		this.selected = undefined;
		this.emit(this.selectionEvent());
	}
	async select(session: GuiSession, takeRemote?: TakeRemoteWorkspace) {
		return this.selectTarget(session, this.beginNavigation(), { takeRemote });
	}
	private async selectTarget(session: GuiSession, signal: AbortSignal, { draftFrom, takeRemote, withSession, selectedText }: SelectOptions = {}) {
		const previous = this.selected;
		if (session !== previous) previous?.dialogs?.sudoFor(this.connection)?.close();
		const refreshing = session.refreshCached();
		this.unbind();
		this.selected = session;
		this.host.catalog.schedule();
		if (session.pending) this.pendingSessions.set(session.cwd, session);
		this.emit({ ...this.selectionEvent(), ...(draftFrom ? { draftFrom } : {}) });
		this.emit({ type: "dialogs", value: [] });
		this.emit({ type: "notices", value: [] });
		this.emit({ type: "auth", value: null });
		this.bind();
		const client = this.forSession(session);
		let execution: GuiExecution | undefined;
		try {
			if (refreshing) await refreshing;
			if (signal.aborted) return { cancelled: true };
			execution = await session.ensure(client, takeRemote);
		} catch (error) {
			if (signal.aborted) return { cancelled: true };
			this.unbind();
			this.selected = previous && this.host.sessions.get(previous.id);
			this.host.catalog.schedule();
			this.emit(this.selectionEvent());
			this.bind();
			throw error;
		}
		if (signal.aborted) return { cancelled: true };
		this.lastViewed.set(session.cwd, session.id);
		this.host.acceptInitial(session);
		if (selectedText) this.emit({ type: "editor", sessionId: session.id, text: selectedText, mode: "replace" });
		if (withSession) {
			if (!execution) throw new Error("远程工作区未连接，当前会话只读。");
			await execution.withSession(client, withSession);
		}
		return { cancelled: false };
	}

	readDraft(sessionId: string): string { return this.drafts.get(sessionId) ?? ""; }
	forSession(session: GuiSession): SessionClient {
		return {
			readDraft: () => this.readDraft(session.id),
			writeDraft: (text) => { if (this.host.sessions.get(session.id) === session) this.drafts.set(session.id, text); },
			emit: (event) => { if (!this.closed && (event.type === "download" || event.type === "editor" || this.selected === session)) this.emit(event); },
			newSession: (options) => this.newSession(session, options),
			fork: (entryId, options) => this.fork(session, entryId, options),
			switchSession: (file, options) => this.openSession({ path: file }, options),
		};
	}
	private async newSession(source: GuiSession, options?: Parameters<ExtensionCommandContext["newSession"]>[0]) {
		if (options) return this.createSession(source, options);
		if (this.creating?.cwd === source.cwd) return this.creating.task;
		const pending = this.pendingSessions.get(source.cwd);
		const task = this.createSession(pending?.pending && !pending.removing ? pending : source);
		this.creating = { cwd: source.cwd, task };
		try { return await task; }
		finally { if (this.creating?.task === task) delete this.creating; }
	}
	private async createSession(source: GuiSession, options?: Parameters<ExtensionCommandContext["newSession"]>[0]) {
		const signal = this.beginNavigation();
		const manager = createWorkspaceManager(source);
		if (options?.parentSession) manager.newSession({ parentSession: options.parentSession });
		await source.use(this.forSession(source), async (execution) => {
			const { model, thinkingLevel, sessionManager } = execution.runtime.session;
			if (model) manager.appendModelChange(model.provider, model.id);
			manager.appendThinkingLevelChange(thinkingLevel);
			const speed = getCodexSpeed(model?.provider, sessionManager.getBranch());
			if (speed !== null && speed !== "normal") manager.appendCustomEntry(CODEX_SPEED_ENTRY, speed);
		});
		if (signal.aborted) return { cancelled: true };
		if (options?.setup) {
			await options.setup(sdkManager(manager));
			if (signal.aborted) return { cancelled: true };
		}
		const session = this.host.register(manager, { type: "session_start", reason: "new", previousSessionFile: source.file });
		const replacing = options === undefined && source.pending;
		if (replacing) this.drafts.set(session.id, this.readDraft(source.id));
		const result = await this.selectTarget(session, signal, { draftFrom: replacing ? source.id : undefined, withSession: options?.withSession });
		if (!result.cancelled && replacing && source.pending && source.canRelease) {
			if (this.host.initial === source) this.host.initial = session;
			await this.host.remove([source.file]);
		}
		return result;
	}
	private async openSession(target: SessionTarget, options?: Parameters<ExtensionCommandContext["switchSession"]>[1]) {
		const signal = this.beginNavigation();
		const session = "id" in target ? this.host.sessions.get(target.id) : await this.host.openFile(target.path);
		if (signal.aborted) return { cancelled: true };
		if (!session) throw new Error("会话已不存在。");
		session.retryOfflineHistory();
		return this.selectTarget(session, signal, options);
	}
	private async fork(source: GuiSession, entryId: string, options?: Parameters<ExtensionCommandContext["fork"]>[1]) {
		const signal = this.beginNavigation();
		return source.use(this.forSession(source), (execution) => execution.change(async () => {
			const session = execution.runtime.session;
			const position = options?.position ?? "before";
			const before = await session.extensionRunner.emit({ type: "session_before_fork", entryId, position });
			if (before?.cancel || signal.aborted) return { cancelled: true };
			const entry = session.sessionManager.getEntry(entryId);
			if (!entry) throw new Error("分支起点不是有效消息。");
			let selectedText: string | undefined;
			if (position === "before") {
				if (entry.type !== "message" || entry.message.role !== "user") throw new Error("分支起点不是有效消息。");
				const { content } = entry.message;
				selectedText = typeof content === "string" ? content : content.filter((block) => block.type === "text").map((block) => block.text).join("");
			}
			const target = position === "at" ? entry.id : entry.parentId;
			let manager: SessionManager;
			if (target) {
				manager = openHistoryManager(source.file);
				manager.createBranchedSession(target);
			} else {
				manager = createWorkspaceManager(source);
				manager.newSession({ parentSession: source.file });
			}
			const forked = this.host.register(manager, { type: "session_start", reason: "fork", previousSessionFile: source.file });
			const result = await this.selectTarget(forked, signal, { withSession: options?.withSession, selectedText });
			return result.cancelled || selectedText === undefined ? result : { ...result, selectedText };
		}));
	}

	dispatch<A extends GuiAction>(action: A, sessionId: string | null): Promise<GuiActionResult<A>>;
	dispatch(action: GuiAction, sessionId: string | null): Promise<GuiActionResult> {
		return this.host.track(this.perform(action, sessionId));
	}
	private async perform(action: GuiAction, sessionId: string | null): Promise<GuiActionResult> {
		if (this.closed) throw new Error("客户端已断开。");
		switch (action.action) {
			case "observe": {
				if (this.observing === action.visible) return;
				this.observing = action.visible;
				const session = this.selected;
				if (!action.visible) this.unbind();
				else if (session) {
					await session.refreshCached();
					if (!this.observing || this.closed || this.selected !== session) return;
					this.bind();
					await session.ensure(this.forSession(session));
				}
				return;
			}
			case "cancelSessionSearch": await this.search.cancel(action.id); return;
			case "removeStorage": await this.host.manageStorage(() => this.storage.remove(action.ids)); return;
			case "saveMcpConfig": await saveMcpConfig(action.original, action.content); return;
			case "saveSshConfig": await saveSshConfig(action.original, action.content); return;
			case "saveModelServices": await saveModelServices(action.original, action.content); return;
			case "saveModuleConfig": await saveModuleConfig(action.id, action.original, action.content); return;
			case "saveGuiConfig": this.host.applyGuiConfig(await saveGuiConfig(action.original, action.content)); return;
			case "startupChangelog": await this.host.changelog.finish(this.id, action.shown); return;
			case "sessions":
				this.allSessions = action.all;
				await this.host.catalog.refresh(); return;
			case "openSession": case "workspace": {
				if (action.action === "openSession") await this.openSession(action);
				else await this.selectWorkspace(action.path, sessionId === null ? this.host.workspaceRoot : this.resolveSession(sessionId).cwd);
				if (action.navigationId !== undefined) this.emit({ type: "navigationComplete", id: action.navigationId });
				return;
			}
			case "deleteSession": await this.host.remove([action.path]); return;
			case "removeWorkspace": {
				if (action.path === this.host.workspaceRoot || [...this.host.clients].some((client) => client.selected?.cwd === action.path))
					throw new Error("不能移除启动目录或当前工作区。");
				const files = [
					...await readSessionPaths(action.path),
					...[...this.host.sessions.values()].filter((session) => session.cwd === action.path).map((session) => session.file),
				];
				if (!files.length) throw new Error("工作区已不在列表中。");
				await this.host.remove(files); return;
			}
			case "renameSession": await this.host.rename(action.path, action.name, this); return;
			case "autoTitleSession": {
				const target = await this.host.openFile(action.path);
				await target.refreshCached();
				const client = this.forSession(target);
				await target.use(client, (execution) => execution.generateTitle(client));
				return;
			}
		}
		const source = this.resolveSession(sessionId);
		if (action.action === "draft") {
			this.drafts.set(source.id, action.text);
			return;
		}
		if (action.action === "rename" && source.offline) return this.host.rename(source.file, action.name, this);
		if (action.action === "new") { await this.newSession(source); return; }
		if (action.action === "fork") { await this.fork(source, action.entryId); return; }
		if (action.action === "import") {
			const signal = this.beginNavigation();
			const manager = await importSession(action.content, source, signal);
			if (!signal.aborted) await this.selectTarget(this.host.register(manager), signal);
			return;
		}
		const client = this.forSession(source);
		if (action.action === "restoreSession") {
			await source.use(client, (execution) => execution.change(async () => {
				await withWorkspaceLocation(action.path, source.cwd, this.lifetime.signal, async ({ cwd, sdkCwd }) => {
					if (!(await stat(sdkCwd)).isDirectory()) throw new Error("工作目录不是文件夹。");
					SessionManager.forkFrom(source.file, sdkCwd, isRemoteLocation(cwd) ? sdkCwd : undefined);
				});
				await this.host.catalog.refresh();
			}));
			return;
		}
		if (action.action === "dialog") {
			const dialogs = source.dialogs;
			if (!dialogs) throw new Error("对话框已结束，请刷新当前状态。");
			dialogs.respond(action, source === this.selected ? this.connection : undefined);
			return;
		}
		if (action.action === "clearNotices" || action.action === "abort" || action.action === "cancelLogin") return source.control(action, client);
		if (action.action === "prompt") {
			// 内置命令可能替换并释放 source，先结束本次占用。
			const next = await source.use(client, execution => execution.dispatch(action, client));
			if (next) await this.perform(next, source.id);
			return;
		}
		return source.use(client, (execution) => execution.dispatch(action, client));
	}
	query<Q extends GuiQuery>(query: Q, sessionId: string | null): Promise<GuiQueryResults[Q["query"]]>;
	query(query: GuiQuery, sessionId: string | null): Promise<GuiQueryResults[GuiQuery["query"]]> {
		return this.host.track(this.readQuery(query, sessionId));
	}
	private async readQuery(query: GuiQuery, sessionId: string | null): Promise<GuiQueryResults[GuiQuery["query"]]> {
		if (this.closed) throw new Error("客户端已断开。");
		if (query.query === "searchSessions") {
			if (query.cwd !== (this.selected?.cwd ?? this.host.workspaceRoot)) throw new Error("工作区已切换，请重新搜索。");
			return this.search.start(query.cwd, query.text);
		}
		if (query.query === "continueSessionSearch") return this.search.next(query.id);
		if (query.query === "storage") return this.host.manageStorage(() => this.storage.read());
		if (query.query === "mcpConfig") return readMcpConfig();
		if (query.query === "sshConfig") return readSshConfig();
		if (query.query === "modelServices") return readModelServices();
		if (query.query === "guiConfig") return readGuiConfig();
		if (query.query === "startupChangelog") return this.host.changelog.read(this.id, this.host.localRoot);
		if (query.query === "availableVersion") return this.host.checkVersion();
		if (query.query === "moduleConfig") return readModuleConfig(query.id);
		if (query.query === "searchApiKeyAvailable") return resolveSearchApiKey(query.config) !== undefined;
		if (query.query === "directories") return listDirectories(path.resolve(this.host.localRoot, query.path));
		if ("cwd" in query) {
			const session = this.requireSelection();
			if (query.cwd !== session.cwd) throw new Error("工作区已切换，请刷新后重试。");
			return session.withWorktree(this.forSession(session), async tree => {
				switch (query.query) {
					case "lspServers": return readLspServers(tree);
					case "workspaceFiles": return listWorkspaceFiles(tree, query.path);
					case "workspaceGit": return this.host.workspaceGit(query.cwd, tree);
					case "previewFile": {
						const preview = await previewWorkspaceFile(tree, query.path, this.host.workbenchSignal, this.host.workspaceGit(query.cwd, tree));
						const { content } = preview;
						if (content.kind !== "image" && content.kind !== "pdf") return { ...preview, content };
						const url = this.resources.url({ cwd: query.cwd, path: query.path, version: content.version, mime: content.mime, size: content.size });
						return { ...preview, content: { ...content, url } };
					}
				}
			});
		}
		const session = this.resolveSession(sessionId);
		if (query.query === "approvalDetails") {
			if (!session.dialogs) throw new Error("对话框已结束，请刷新当前状态。");
			return session.dialogs.reveal(query.id);
		}
		const offline = session.offline;
		if (offline && query.query === "subagentTranscript") return offline.runs.read(query.runId, query.offset);
		if (offline && query.query === "image") return offline.payloads.image(query.id);
		if (offline && query.query === "toolOutput") return offline.payloads.toolOutput(query.id);
		if (query.query === "files") return session.withWorktree(this.forSession(session), async tree =>
			(await completeWorkspacePaths(tree, query.prefix, canReferenceFile)).map(item => item.value));
		return session.use(this.forSession(session), (execution) => execution.query(query));
	}
	private async selectWorkspace(input: string, base: string) {
		const signal = this.beginNavigation();
		const existing = this.selected?.cwd === input ? this.selected : this.recentSession(input);
		if (existing && (existing !== this.selected || !existing.offline && !existing.execution?.remote?.disconnected())) {
			existing.retryOfflineHistory();
			return this.selectTarget(existing, signal);
		}
		try {
			await withWorkspaceLocation(input, base, signal, async (workspace, takeRemote) => {
				const { cwd } = workspace;
				if (existing && existing.cwd !== cwd) throw new Error("远程工作区路径已变化，请重新选择目标。");
				let recent = existing ?? this.recentSession(cwd);
				if (!recent && !isRemoteLocation(cwd) && !await directoryExists(cwd, signal)) {
					const [file] = await readSessionPaths(cwd);
					if (!file) throw new Error("工作目录不存在或不是文件夹。");
					recent = await this.host.openFile(file);
				}
				if (recent) await recent.prepareReconnect();
				signal.throwIfAborted();
				await this.selectTarget(recent ?? this.host.newSession(workspace), signal, { takeRemote });
			});
		} catch (error) {
			// 首次从工作区列表进入时尚未选择会话。复用这次失败，不再尝试第二次远程连接。
			if (existing || !(error instanceof RemoteConnectionError)) throw error;
			const [file] = await readSessionPaths(input);
			if (!file) throw error;
			const session = await this.host.openFile(file);
			signal.throwIfAborted();
			session.showOffline(error.message);
			await this.selectTarget(session, signal);
		}
	}
	private recentSession(cwd: string) {
		const remembered = this.lastViewed.get(cwd);
		return (remembered ? this.host.sessions.get(remembered) : undefined)
			?? [...this.host.sessions.values()].filter(s => s.cwd === cwd && !s.removing).sort((a, b) => b.lastUsed - a.lastUsed)[0];
	}
	private resolveSession(id: string | null): GuiSession {
		const session = id === null ? undefined : this.host.sessions.get(id);
		if (!session) throw new Error("请先选择有效会话。");
		if (session.removing) throw new Error("会话已关闭或正在删除。");
		return session;
	}
	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.lifetime.abort();
		this.connection?.close();
		this.navigation?.abort();
		this.unbind();
		this.storage.dispose();
		void this.host.track(this.search.close()).catch((error: unknown) => this.host.reportError(error));
		this.host.changelog.release(this.id);
		this.host.clients.delete(this);
		this.host.catalog.schedule();
		this.listeners.clear();
	}
}
