import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { FileToolsHost } from "../file-tools/runtime/host.ts";
import { fail, isFailed, type ToolOutcome } from "../file-tools/shared/result.ts";
import type { FilesystemMount } from "../filesystem/contracts/access.ts";
import { parseSkillPath } from "../skill-context/resources.ts";
import { SkillBranchState } from "../skill-context/state.ts";

interface FileRoute {
	readonly host: FileToolsHost;
	readonly cwd: string;
	readonly mount?: FilesystemMount & { key: string };
}

/** SSH 会话的普通路径始终在远端。技能路径只接受当前分支已授权的挂载。 */
export class SshFileRoutes {
	private readonly branch = new SkillBranchState();
	private readonly approved = new WeakMap<object, string>();

	constructor(
		readonly workspace: Pick<FileRoute, "host" | "cwd">,
		readonly localSkills: FileToolsHost | undefined,
		private readonly projectId: string | undefined,
	) {}

	resolve(ctx: ExtensionContext, path: string): ToolOutcome<FileRoute> {
		if (!path.startsWith("skill://")) return this.workspace;
		const locator = parseSkillPath(path);
		if (locator.kind === "error") return fail("INVALID_PATH", locator.message, { path });
		const skill = this.branch.read(ctx.sessionManager).get(locator.skillName);
		if (skill && this.localSkills) {
			const mount = { logicalRoot: `skill://${skill.name}`, nativeRoot: skill.root, key: JSON.stringify([skill.remoteWorkspace, skill.root]) };
			if (skill.remoteWorkspace === undefined) return { host: this.localSkills, cwd: ctx.cwd, mount };
			if (skill.remoteWorkspace === this.projectId && ctx.isProjectTrusted()) return { ...this.workspace, mount };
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
		let site: FileRoute | undefined;
		for (const path of paths) {
			const route = this.resolve(ctx, path);
			if (isFailed(route)) return route;
			if (approved !== undefined && approved !== route.mount?.key) return fail("ACCESS_DENIED", "Skill mount changed after approval.", { path });
			if (site && site.host !== route.host) return fail("INVALID_OPERATION", "Search local skill resources and remote paths in separate calls.");
			site = route;
			if (route.mount) mounts.push(route.mount);
		}
		const { host, cwd } = site ?? this.workspace;
		return { host, cwd, pathAccess: { mounts, managedSchemes: ["skill"] } };
	}
}
