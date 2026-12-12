import { join } from "node:path";
import { installationRoot } from "../../../platform/installation.ts";
import type { SessionManager } from "../../../session/history/manager.ts";
import type { WorkspaceSite } from "../../../workspace/site.ts";
import type { FilesystemMount, FilesystemPathAccess } from "../../../workspace/filesystem/contracts/access.ts";
import { parseSkillPath } from "../../../context/skills/resources.ts";
import { loadedSkillsByName } from "../../../context/skills/state.ts";
import type { SkillLoadEntry } from "../../../context/skills/types.ts";
import type { FileToolsHostOpenOptions } from "../runtime/host.ts";
import type { ObservationEntry } from "../runtime/observation-store.ts";
import { fail, isFailed, type ToolOutcome } from "../shared/result.ts";
import type { FileCall, FileOutcome } from "./calls.ts";
import type { FileMutation } from "./local-tools.ts";

export interface FileContext {
	cwd: string;
	isProjectTrusted(): boolean;
	sessionManager: Pick<SessionManager, "getBranch" | "getSessionId">;
	signal?: AbortSignal | undefined;
}

export interface FileEndpoint {
	execute<C extends FileCall>(call: C, options: FileToolsHostOpenOptions & { pathAccess: FilesystemPathAccess }, mutation?: FileMutation): Promise<FileOutcome<C>>;
	sessionObservations(session: string): readonly ObservationEntry[] | Promise<readonly ObservationEntry[]>;
	restoreSession(session: string, entries: readonly ObservationEntry[]): void | Promise<void>;
	dispose(): void | Promise<void>;
}

export interface WorkspaceEndpoint extends FileEndpoint {
	batches: {
		capture(ids: string[]): void | Promise<void>;
		started(id: string): void | Promise<void>;
		ended(id: string): void | Promise<void>;
	};
	mayTrackMutation(session: string): boolean;
	beginMutation(id: string, options: FileToolsHostOpenOptions): Promise<boolean>;
	endMutation(id: string, finished: boolean): Promise<void>;
}

export interface FileSite<T extends FileEndpoint = FileEndpoint> {
	host: T;
	location: WorkspaceSite;
}

type Route = { site: FileSite; mount?: FilesystemMount & { key: string } };

/** 普通路径属于工作区。技能路径属于本分支已加载的原件。 */
export class FileRoutes {
	private readonly approved = new WeakMap<object, { path: string; cwd: string; key: string | undefined }>();

	constructor(readonly workspace: FileSite<WorkspaceEndpoint>, readonly personal: FileSite | undefined, private readonly projectId?: string) {}

	skillSite(remoteWorkspace: string | undefined, isTrusted: () => boolean): FileSite | undefined {
		if (remoteWorkspace === undefined) return this.personal;
		if (remoteWorkspace === this.projectId && isTrusted()) return this.workspace;
	}

	private pathResolver(ctx: FileContext) {
		let loads: Map<string, SkillLoadEntry> | undefined;
		return (path: string): ToolOutcome<Route> => {
			if (!path.startsWith("skill://")) return { site: this.workspace };
			const locator = parseSkillPath(path);
			if (locator.kind === "error") return fail("INVALID_PATH", locator.message, { path });
			loads ??= loadedSkillsByName(ctx.sessionManager.getBranch());
			const skill = loads.get(locator.skillName);
			const site = skill && this.skillSite(skill.remoteWorkspace, () => ctx.isProjectTrusted());
			if (!skill || !site) return fail("ACCESS_DENIED", "Mounted path is not authorized.", { path });
			return { site, mount: { logicalRoot: `skill://${skill.name}`, nativeRoot: skill.root, key: JSON.stringify([skill.remoteWorkspace, skill.root]) } };
		};
	}

	inspect(ctx: FileContext, input: { path: string }) {
		const { path } = input;
		const route = this.pathResolver(ctx)(path);
		if (isFailed(route)) return route;
		const site = route.site.location, cwd = site.cwd(ctx), key = route.mount?.key;
		return { site, cwd, key, approve: () => this.approved.set(input, { path, cwd, key }) };
	}

	resolveCall(ctx: FileContext, [tool, input]: FileCall) {
		// 随包文档始终由宿主只读提供，远程会话也不依赖远端安装目录。
		if (tool === "read" && input.path.startsWith("opi://docs/") && this.personal) {
			const mount = { logicalRoot: "opi://docs", nativeRoot: join(installationRoot(), "docs") };
			return { host: this.personal.host, cwd: this.personal.location.cwd(ctx), pathAccess: { mounts: [mount], managedSchemes: ["opi"] } };
		}
		const paths = typeof input.path === "string" ? [input.path] : input.path ?? [];
		const approved = this.approved.get(input);
		if (approved && approved.path !== input.path) return fail("ACCESS_DENIED", "File path changed after approval.", { path: approved.path });
		const mounts: FilesystemMount[] = [];
		let target: FileSite | undefined;
		const search = tool === "find" || tool === "grep";
		const resolve = this.pathResolver(ctx);
		for (const path of paths) {
			const locator = search && path.startsWith("skill://") ? path.split("/", 3).join("/") : path;
			const route = resolve(locator);
			if (isFailed(route)) {
				// 搜索按范围报告错误。未授权的技能不挂载，也不参与端点选择。
				if (search) continue;
				return route;
			}
			if (approved && approved.key !== route.mount?.key) return fail("ACCESS_DENIED", "Skill mount changed after approval.", { path });
			if (target && target !== route.site) return fail("INVALID_OPERATION", "Search resources on different filesystems in separate calls.");
			target = route.site;
			if (route.mount) mounts.push(route.mount);
		}
		const site = target ?? this.workspace, cwd = site.location.cwd(ctx);
		if (approved && approved.cwd !== cwd) return fail("ACCESS_DENIED", "File path changed after approval.", { path: approved.path });
		return { host: site.host, cwd, pathAccess: { mounts, managedSchemes: ["skill"] } };
	}
}
