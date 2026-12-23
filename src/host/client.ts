import { readFile } from "node:fs/promises";
import path from "node:path";
import { readLspServers } from "./workspace/lsp-servers.ts";
import { readWorkspaceBranch } from "./workspace/workspace-git.ts";
import { randomUUID } from "node:crypto";
import type { ClientAction, ClientActionResult, ReportKind } from "../protocol/actions.ts";
import type { HostConnection } from "../protocol/connection.ts";
import type { ClientQuery, ClientQueryResults } from "../protocol/queries.ts";
import type { SessionTarget } from "../protocol/session-snapshot.ts";
import type { ClientAttention } from "../protocol/schema.ts";
import type { HostEvent } from "../protocol/events.ts";
import type { AuthEvent } from "@earendil-works/pi-ai";
import type { AppHost } from "./app-host.ts";
import type { HostSession } from "./sessions/host-session.ts";
import { readGuiConfig, saveGuiConfig } from "./config/preferences.ts";
import { readModuleConfig, saveModuleConfig } from "./config/module-config.ts";
import { findBash } from "../harness/platform/process/shell-config.ts";
import { resolveSearchApiKey } from "../harness/tools/web/search-providers/api-key.ts";
import { readMcpConfig, saveMcpConfig } from "./config/mcp-config.ts";
import { readSshConfig, saveSshConfig } from "./config/ssh-config.ts";
import { readAgentFiles } from "../harness/context/resources/agents.ts";
import { saveSubagentProfile } from "./config/subagent-profiles.ts";
import { readModelServices, saveModelServices } from "./config/model-services.ts";
import { listDirectories } from "./workspace/directories.ts";
import { completeWorkspacePaths } from "../harness/workspace/filesystem/services/path-completion.ts";
import { canReferenceFile } from "../protocol/workspace.ts";
import { forkSession, newSessionFrom, prepareImport, prepareRestore } from "./sessions/create.ts";
import { directoryExists } from "../harness/workspace/filesystem/platform/node/native-filesystem.ts";
import { listWorkspaceFiles, previewWorkspaceFile, readImageResource, workspacePaths } from "./workspace/workspace-files.ts";
import { type AuthorizedFile, FileResources, RESOURCE_BLOCK } from "./workspace/file-resource.ts";
import { HostStorage } from "./storage/service.ts";
import { SessionSearchTask } from "./search/search-task.ts";
import { readSessionPaths } from "../harness/session/history/catalog.ts";
import { isRemoteLocation } from "../harness/workspace/remote/connections/target.ts";
import { RemoteConnectionError } from "../harness/runtime/workspace-bindings/connect.ts";
import { withWorkspaceLocation, type TakeRemoteWorkspace } from "./workspace/open.ts";

interface SelectOptions {
	signal?: AbortSignal;
	draftFrom?: string | undefined;
	takeRemote?: TakeRemoteWorkspace | undefined;
}

/** 每个连接独立导航。操作始终使用提交时的会话标识。 */
export class AppClient implements HostConnection {
	readonly id = randomUUID();
	private readonly resources = new FileResources();
	private readonly storage: HostStorage;
	private readonly search: SessionSearchTask;
	selected: HostSession | undefined;
	private listeners = new Set<(event: HostEvent) => void>();
	private unsubscribe: (() => void) | undefined;
	get closed() { return this.lifetime.signal.aborted; }
	private observing = true;
	private report: ReportKind | undefined;
	private connection?: { refreshDialogs(): void; close(): void };
	private attention: ClientAttention | null = null;
	private authLink: AuthEvent | undefined;
	private authProgress: AuthEvent | undefined;
	get focused(): boolean { return this.attention?.focused === true; }
	get notificationDestination(): string | null { return this.nativeDestination ?? this.attention?.destination ?? null; }
	private navigation?: AbortController;
	private lifetime = new AbortController();
	private lastViewed = new Map<string, string>();
	private pendingSessions = new Map<string, HostSession>();
	private creating?: { cwd: string; task: Promise<void> };

	constructor(readonly host: AppHost, private readonly nativeDestination?: string) {
		this.storage = new HostStorage(host, this.lifetime.signal);
		this.search = new SessionSearchTask(host.sessionSearch, (error) => this.reportError(error));
	}

	private requireSelection(): HostSession {
		if (!this.selected) throw new Error("请先选择有效会话。");
		return this.selected;
	}
	private resolveFileResource(token: string) {
		if (this.closed) throw new Error("客户端已断开。");
		const session = this.requireSelection();
		return { session, resource: this.resources.resolve(token, session.cwd) };
	}
	async workspacePaths(cwd: string, signal: AbortSignal) {
		const session = this.requireSelection();
		if (session.cwd !== cwd) throw new Error("工作区已切换，请重新搜索。");
		return this.host.track(session.withWorktree(this, tree => workspacePaths(tree, AbortSignal.any([signal, this.lifetime.signal]))));
	}
	async readImageResource(token: string, signal: AbortSignal) {
		const { session, resource } = this.resolveFileResource(token);
		return this.host.track(session.withWorktree(this, tree => readImageResource(tree, resource, AbortSignal.any([signal, this.lifetime.signal]))));
	}
	async openFileResource(token: string, signal: AbortSignal): Promise<AuthorizedFile | null> {
		const { session, resource } = this.resolveFileResource(token);
		if (!isRemoteLocation(resource.cwd)) return resource;
		const { version, size, mime } = resource;
		const stat = await session.withRemote(this, ({ native }) => native.previewStat(resource.path, signal));
		return stat?.version === version ? { remote: true, version, size, mime } : null;
	}
	readResourceBlock(token: string, position: number, length: number, signal: AbortSignal) {
		const { session, resource } = this.resolveFileResource(token);
		if (!Number.isSafeInteger(position) || position < 0 || !Number.isInteger(length) || length <= 0 || length > RESOURCE_BLOCK || position + length > resource.size) throw new Error("无效远程预览区间。");
		return session.withRemote(this, ({ native }) => native.readPreview(resource.path, resource.version, position, length, signal));
	}

	readonly emit = (event: HostEvent) => {
		if (event.type === "auth") {
			const { value } = event;
			if (!value || value.type === "auth_url" || value.type === "device_code") {
				this.authLink = value ?? undefined;
				this.authProgress = undefined;
			} else this.authProgress = value;
		}
		if (event.type === "sessionsDeleted") {
			const deleted = new Set(event.ids);
			for (const [cwd, session] of this.pendingSessions) if (deleted.has(session.id)) this.pendingSessions.delete(cwd);
			for (const [cwd, id] of this.lastViewed) if (deleted.has(id)) this.lastViewed.delete(cwd);
		}
		const value = this.withPrivateDialog(event);
		for (const listener of this.listeners) listener(value);
	};
	private withPrivateDialog(event: HostEvent): HostEvent {
		if (event.type !== "dialogs") return event;
		const dialog = this.selected?.dialogs?.sudoFor(this.connection)?.dialog;
		return dialog ? { type: "dialogs", value: [dialog, ...event.value] } : event;
	}
	reportError(error: unknown): void { this.emit({ type: "feedback", message: error instanceof Error ? error.message : String(error), tone: "error" }); }
	subscribe(listener: (event: HostEvent) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	replay(listener: (event: HostEvent) => void): void {
		this.host.replay(listener);
		listener(this.selectionEvent());
		if (this.authLink) listener({ type: "auth", value: this.authLink });
		if (this.authProgress) listener({ type: "auth", value: this.authProgress });
		if (this.selected) this.selected.replay((event) => listener(this.withPrivateDialog(event)), this.report);
		else listener({ type: "snapshot", value: null });
	}
	connect(receive: (event: HostEvent) => void, onClose?: () => void) {
		this.connection?.close();
		const unsubscribe = this.subscribe(receive);
		const connection = {
			refreshDialogs: () => this.emit({ type: "dialogs", value: this.selected?.dialogs?.list() ?? [] }),
			close: () => {
				if (this.connection !== connection) return;
				delete this.connection;
				this.attention = null;
				unsubscribe();
				this.closeSearch();
				onClose?.();
				this.selected?.dialogs?.sudoFor(connection)?.close();
			},
		};
		this.connection = connection;
		this.replay(receive);
		return {
			attend: (value: ClientAttention) => {
				if (this.connection !== connection) return;
				this.attention = value;
				if (value.focused) this.host.deliverPiUpdate();
			},
			close: connection.close,
		};
	}
	private selectionEvent(): Extract<HostEvent, { type: "selected" }> {
		const session = this.selected;
		return { type: "selected", session: session ? { id: session.id, cwd: session.cwd, path: session.file } : null };
	}
	private unbind(): void { this.unsubscribe?.(); this.unsubscribe = undefined; }
	private bind(): void {
		if (!this.observing || !this.selected || this.unsubscribe) return;
		this.unsubscribe = this.selected.subscribe(this.emit, this.report);
		this.selected.replay(this.emit, this.report);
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
	async select(session: HostSession, { signal = this.beginNavigation(), draftFrom, takeRemote }: SelectOptions = {}) {
		if (session.removing) throw new Error("会话正在删除。");
		const previous = this.selected;
		if (session !== previous) previous?.dialogs?.sudoFor(this.connection)?.close();
		const refreshing = session.refreshCached();
		this.unbind();
		this.selected = session;
		this.host.catalog.schedule();
		if (session.pending) this.pendingSessions.set(session.cwd, session);
		this.emit({ ...this.selectionEvent(), ...(draftFrom ? { draftFrom } : {}) });
		this.emit({ type: "auth", value: null });
		this.bind();
		try {
			if (refreshing) await refreshing;
			if (signal.aborted) return;
			await session.load(this, takeRemote);
		} catch (error) {
			if (signal.aborted) return;
			this.unbind();
			this.selected = previous && !previous.removing ? this.host.sessions.get(previous.id) : undefined;
			this.host.catalog.schedule();
			this.emit(this.selectionEvent());
			this.bind();
			throw error;
		}
		if (signal.aborted) return;
		this.lastViewed.set(session.cwd, session.id);
		this.host.acceptInitial(session);
	}

	private async newSession(source: HostSession) {
		if (this.creating?.cwd === source.cwd) return this.creating.task;
		const pending = this.pendingSessions.get(source.cwd);
		const task = this.createSession(pending?.pending && !pending.removing ? pending : source);
		this.creating = { cwd: source.cwd, task };
		try { await task; }
		finally { if (this.creating?.task === task) delete this.creating; }
	}
	private async createSession(source: HostSession) {
		const signal = this.beginNavigation();
		const { manager, event } = await source.withInteractive(this, interactive => newSessionFrom(source, interactive.runtime.session));
		if (signal.aborted) return;
		const session = this.host.register(manager, event);
		await this.select(session, { signal, draftFrom: source.pending ? source.id : undefined });
		if (signal.aborted || !source.pending || !source.canRelease) return;
		if (this.host.initial === source) this.host.initial = session;
		await this.host.remove([source.file]);
	}
	private async openSession(target: SessionTarget) {
		const signal = this.beginNavigation();
		const session = "id" in target ? this.host.sessions.get(target.id) : await this.host.openFile(target.path);
		if (signal.aborted) return;
		if (!session) throw new Error("会话已不存在。");
		session.retryOfflineHistory();
		return this.select(session, { signal });
	}
	private fork(source: HostSession, entryId: string) {
		const signal = this.beginNavigation();
		return source.withInteractive(this, interactive => interactive.change(async () => {
			if (signal.aborted) return;
			const { manager, event, selectedText } = forkSession(source, interactive.runtime.session, entryId);
			const forked = this.host.register(manager, event);
			await this.select(forked, { signal });
			if (!signal.aborted && selectedText) this.emit({ type: "editor", sessionId: forked.id, text: selectedText, mode: "replace" });
		}));
	}

	dispatch<A extends ClientAction>(action: A, sessionId: string | null): Promise<ClientActionResult<A>>;
	dispatch(action: ClientAction, sessionId: string | null): Promise<ClientActionResult> {
		return this.host.track(this.perform(action, sessionId));
	}
	private async perform(action: ClientAction, sessionId: string | null): Promise<ClientActionResult> {
		if (this.closed) throw new Error("客户端已断开。");
		switch (action.action) {
			case "observe": {
				this.report = action.visible ? action.report : undefined;
				if (this.observing === action.visible) {
					if (this.unsubscribe) this.selected?.setReport(this.emit, this.report);
					return;
				}
				this.observing = action.visible;
				if (!action.visible) return this.unbind();
				const session = this.selected;
				if (!session) return;
				await session.refreshCached();
				if (!this.observing || this.closed || this.selected !== session) return;
				this.bind();
				await session.load(this);
				return;
			}
			case "cancelSessionSearch": return this.search.cancel(action.id);
			case "removeStorage": return this.host.manageStorage(() => this.storage.remove(action.ids));
			case "saveMcpConfig": return saveMcpConfig(action.original, action.content);
			case "saveSshConfig": return saveSshConfig(action.original, action.content);
			case "saveSubagentProfile": return saveSubagentProfile(action.source, action.file, action.original, action.content);
			case "saveModelServices": return saveModelServices(action.original, action.content);
			case "saveModuleConfig": return saveModuleConfig(action.id, action.original, action.content);
			case "saveGuiConfig": this.host.applyGuiConfig(await saveGuiConfig(action.original, action.content)); return;
			case "sessions": return this.host.catalog.refresh(action);
			case "openSession": case "workspace": {
				const owner = this.connection;
				if (action.action === "openSession") await this.openSession(action);
				else await this.selectWorkspace(action.path, sessionId === null ? this.host.workspaceRoot : this.resolveSession(sessionId).cwd);
				if (action.navigationId !== undefined && owner === this.connection) this.emit({ type: "navigationComplete", id: action.navigationId });
				return;
			}
			case "deleteSession": return this.host.remove([action.path]);
			case "removeWorkspace": return this.host.removeWorkspace(action.path);
			case "renameSession": return this.host.rename(action.path, action.name, this);
			case "autoTitleSession": {
				const target = await this.host.openFile(action.path);
				await target.refreshCached();
				return target.withInteractive(this, interactive => interactive.generateTitle());
			}
		}
		const source = this.resolveSession(sessionId);
		if (action.action === "rename" && source.offline) return this.host.rename(source.file, action.name, this);
		if (action.action === "new") return this.newSession(source);
		if (action.action === "fork") return this.fork(source, action.entryId);
		if (action.action === "import") {
			const signal = this.beginNavigation();
			const content = "content" in action ? action.content : await readFile(path.resolve(source.sdkCwd, action.path), { encoding: "utf8", signal });
			const copy = await prepareImport(content, source);
			const manager = await this.host.copySession(copy, signal);
			if (!signal.aborted) await this.select(this.host.register(manager), { signal });
			return;
		}
		if (action.action === "restoreSession") {
			return source.withInteractive(this, interactive => interactive.change(async () => {
				const { signal } = this.lifetime;
				const copy = await prepareRestore(source, action.path, signal);
				await this.host.copySession(copy, signal);
				await this.host.catalog.refresh();
			}));
		}
		if (action.action === "dialog") return source.requireDialogs().respond(action, source === this.selected ? this.connection : undefined);
		if (action.action === "clearNotices" || action.action === "pause" || action.action === "abort" || action.action === "cancelLogin") return source.control(action, this);
		if (action.action === "prompt") return source.withInteractive(this, interactive => interactive.dispatch(action).finally(source.refreshHistory));
		return source.withInteractive(this, interactive => interactive.dispatch(action));
	}
	query<Q extends ClientQuery>(query: Q, sessionId: string | null): Promise<ClientQueryResults[Q["query"]]>;
	query(query: ClientQuery, sessionId: string | null): Promise<ClientQueryResults[ClientQuery["query"]]> {
		return this.host.track(this.readQuery(query, sessionId));
	}
	private async readQuery(query: ClientQuery, sessionId: string | null): Promise<ClientQueryResults[ClientQuery["query"]]> {
		if (this.closed) throw new Error("客户端已断开。");
		if (query.query === "searchSessions") {
			if (query.cwd !== (this.selected?.cwd ?? this.host.workspaceRoot)) throw new Error("工作区已切换，请重新搜索。");
			return this.search.start(query.id, query.cwd, query.text);
		}
		if (query.query === "continueSessionSearch") return this.search.next(query.id);
		if (query.query === "storage") return this.host.manageStorage(() => this.storage.read());
		if (query.query === "mcpConfig") return readMcpConfig();
		if (query.query === "sshConfig") return readSshConfig();
		if (query.query === "subagentProfiles") return readAgentFiles();
		if (query.query === "modelServices") return readModelServices();
		if (query.query === "guiConfig") return readGuiConfig();
		if (query.query === "moduleConfig") return readModuleConfig(query.id);
		if (query.query === "searchApiKeyAvailable") return resolveSearchApiKey(query.config) !== undefined;
		if (query.query === "bashAvailable") return !("error" in findBash(query.config || null));
		if (query.query === "directories") return listDirectories(path.resolve(this.host.localRoot, query.path));
		if ("cwd" in query) {
			const session = this.requireSelection();
			if (query.cwd !== session.cwd) throw new Error("工作区已切换，请刷新后重试。");
			return session.withWorktree(this, async tree => {
				switch (query.query) {
					case "lspServers": return readLspServers(tree);
					case "workspaceFiles": return listWorkspaceFiles(tree, query.path);
					case "workspaceGit": return this.host.workspaceGit(query.cwd, tree);
					case "workspaceBranch": return readWorkspaceBranch(tree, this.host.signal);
					case "previewFile": {
						const preview = await previewWorkspaceFile(tree, query.path, this.host.signal, () => this.host.workspaceGit(query.cwd, tree));
						const { content } = preview;
						if (content.kind !== "image" && content.kind !== "pdf") return { ...preview, content };
						const token = this.resources.sign({ cwd: query.cwd, path: query.path, version: content.version, mime: content.mime, size: content.size });
						return { ...preview, content: { ...content, clientId: this.id, token } };
					}
				}
			});
		}
		const session = this.resolveSession(sessionId);
		if (query.query === "approvalDetails") return session.requireDialogs().reveal(query.id);
		if (query.query === "files") return session.withWorktree(this, tree => completeWorkspacePaths(tree, query.prefix, canReferenceFile));
		return session.query(this, query);
	}
	private async selectWorkspace(input: string, base: string) {
		const signal = this.beginNavigation();
		const existing = this.selected?.cwd === input ? this.selected : this.recentSession(input);
		if (existing && (existing !== this.selected || !existing.offline && !existing.interactive?.remote?.disconnected())) {
			existing.retryOfflineHistory();
			return this.select(existing, { signal });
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
				await this.select(recent ?? this.host.newSession(workspace), { signal, takeRemote });
			});
		} catch (error) {
			// 首次从工作区列表进入时尚未选择会话。复用这次失败，不再尝试第二次远程连接。
			if (existing || !(error instanceof RemoteConnectionError)) throw error;
			const [file] = await readSessionPaths(input);
			if (!file) throw error;
			const session = await this.host.openFile(file);
			signal.throwIfAborted();
			session.rememberOffline(error.message);
			await this.select(session, { signal });
		}
	}
	private recentSession(cwd: string) {
		const remembered = this.lastViewed.get(cwd);
		return (remembered ? this.host.sessions.get(remembered) : undefined)
			?? [...this.host.sessions.values()].filter(s => s.cwd === cwd && !s.removing).sort((a, b) => b.lastUsed - a.lastUsed)[0];
	}
	private resolveSession(id: string | null): HostSession {
		const session = id === null ? undefined : this.host.sessions.get(id);
		if (!session) throw new Error("请先选择有效会话。");
		if (session.removing) throw new Error("会话已关闭或正在删除。");
		return session;
	}
	private closeSearch() {
		void this.host.track(this.search.close()).catch((error: unknown) => this.host.reportError(error));
	}
	close(): void {
		if (this.closed) return;
		this.lifetime.abort();
		if (this.connection) this.connection.close();
		else this.closeSearch();
		this.navigation?.abort();
		this.unbind();
		this.storage.dispose();
		this.host.clients.delete(this);
		this.host.catalog.schedule();
		this.listeners.clear();
	}
}
