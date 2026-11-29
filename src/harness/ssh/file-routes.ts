import type { LocalFileTools } from "../file-tools/pi/local-tools.ts";
import type { RemoteFileTools } from "./transport/file-tools.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { fail, isFailed, type ToolOutcome } from "../file-tools/shared/result.ts";
import type { FilesystemMount } from "../filesystem/contracts/access.ts";
import { parseSkillPath } from "../skill-context/resources.ts";
import { SkillBranchState } from "../skill-context/state.ts";

interface FileRoute {
	readonly host: LocalFileTools | RemoteFileTools;
	readonly mount?: FilesystemMount & { key: string };
}

/** SSH 会话的普通路径始终在远端。技能路径只接受当前分支已授权的挂载。 */
export class SshFileRoutes {
	private readonly branch = new SkillBranchState();
	private readonly approved = new WeakMap<object, string>();

	constructor(
		readonly host: RemoteFileTools,
		readonly localSkills: LocalFileTools | undefined,
		private readonly projectId: string | undefined,
	) {}

	resolve(ctx: ExtensionContext, path: string): ToolOutcome<FileRoute> {
		if (!path.startsWith("skill://")) return { host: this.host };
		const locator = parseSkillPath(path);
		if (locator.kind === "error") return fail("INVALID_PATH", locator.message, { path });
		const skill = this.branch.read(ctx.sessionManager).get(locator.skillName);
		if (skill && this.localSkills) {
			const mount = { logicalRoot: `skill://${skill.name}`, nativeRoot: skill.root, key: JSON.stringify([skill.remoteWorkspace, skill.root]) };
			if (skill.remoteWorkspace === undefined) return { host: this.localSkills, mount };
			if (skill.remoteWorkspace === this.projectId && ctx.isProjectTrusted()) return { host: this.host, mount };
		}
		return fail("ACCESS_DENIED", "Mounted path is not authorized.", { path });
	}

	approve(input: object, mountKey: string): void {
		this.approved.set(input, mountKey);
	}

	resolveCall(ctx: ExtensionContext, input: { path?: string | readonly string[] }) {
		const paths = typeof input.path === "string" ? [input.path] : input.path ?? [];
		const mounts: FilesystemMount[] = [];
		const approved = this.approved.get(input);
		let host: FileRoute["host"] | undefined;
		for (const path of paths) {
			const route = this.resolve(ctx, path);
			if (isFailed(route)) return route;
			if (approved !== undefined && approved !== route.mount?.key) return fail("ACCESS_DENIED", "Skill mount changed after approval.", { path });
			if (host && host !== route.host) return fail("INVALID_OPERATION", "Search local skill resources and remote paths in separate calls.");
			host = route.host;
			if (route.mount) mounts.push(route.mount);
		}
		return { host: host ?? this.host, pathAccess: { mounts, managedSchemes: ["skill"] } };
	}
}
