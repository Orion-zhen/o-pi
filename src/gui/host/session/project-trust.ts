import { realpathSync } from "node:fs";
import path from "node:path";
import {
	getAgentDir, hasTrustRequiringProjectResources, ProjectTrustStore, type DefaultProjectTrust, type LoadExtensionsResult,
	type ProjectTrustEventResult, type ProjectTrustUpdate,
} from "@earendil-works/pi-coding-agent";
import { hasRemoteSessionResources } from "../../../harness/project-resources/trust.ts";
import type { RemoteWorkspace } from "../../../harness/remote-workspaces/workspace.ts";
import type { GuiDialogs } from "./dialogs.ts";

interface TrustOption {
	label: string;
	trusted: boolean;
	updates: ProjectTrustUpdate[];
}

export class GuiProjectTrust {
	private store = new ProjectTrustStore(getAgentDir());

	constructor(private decisions: Map<string, boolean>, private dialogs: GuiDialogs, private remote?: RemoteWorkspace) {}

	/** undefined 表示需要进入信任流程。空项目的隐式决定不缓存。 */
	async known(cwd: string): Promise<boolean | undefined> {
		const cached = this.decisions.get(cwd);
		if (cached !== undefined) return cached;
		const required = this.remote ? hasRemoteSessionResources(cwd) || await this.remote.hasTrustResources() : hasTrustRequiringProjectResources(cwd);
		if (!required) return this.store.get(cwd) ?? true;
	}

	async decide(cwd: string, policy: DefaultProjectTrust, { extensions }: LoadExtensionsResult, warn: (message: string) => void) {
		const ui = this.dialogs.context();
		const ctx = { cwd, mode: "print" as const, hasUI: true, ui };
		// 重载使用已加载的扩展，项目扩展不能为自身授予信任。
		const handlers = extensions.filter(ext => ext.sourceInfo.scope !== "project").flatMap(ext =>
			(ext.handlers.get("project_trust") ?? []).map(handler => ({ path: ext.path, handler })));
		let trusted: boolean | undefined;
		for (const { path, handler } of handlers) {
			let result: ProjectTrustEventResult;
			try {
				const value: unknown = await handler({ type: "project_trust", cwd }, ctx);
				if (typeof value !== "object" || value === null || !("trusted" in value)
					|| value.trusted !== "yes" && value.trusted !== "no" && value.trusted !== "undecided") throw new Error("无效 project_trust 决策");
				result = { trusted: value.trusted, remember: "remember" in value && value.remember === true };
			} catch (error) {
				warn(`${path}: ${error instanceof Error ? error.message : String(error)}`);
				continue;
			}
			if (result.trusted === "undecided") continue;
			trusted = result.trusted === "yes";
			if (result.remember) this.store.set(cwd, trusted);
			break;
		}
		trusted ??= this.store.get(cwd) ?? (policy === "ask" ? await this.ask(cwd) : policy === "always");
		this.decisions.set(cwd, trusted);
		return trusted;
	}

	private async ask(cwd: string): Promise<boolean> {
		const resolved = realpathSync(cwd);
		const parent = path.dirname(resolved);
		const choices: TrustOption[] = [
			{ label: "信任项目", trusted: true, updates: [{ path: resolved, decision: true }] },
			...(!this.remote && parent !== resolved ? [{ label: `信任父目录 (${parent})`, trusted: true,
				updates: [{ path: parent, decision: true }, { path: resolved, decision: null }] }] : []),
			{ label: "仅本次信任", trusted: true, updates: [] },
			{ label: "不信任项目", trusted: false, updates: [{ path: resolved, decision: false }] },
			{ label: "仅本次不信任", trusted: false, updates: [] },
		];
		const label = this.remote ? `${this.remote.target.authority}:${this.remote.root}` : cwd;
		const answer = await this.dialogs.context().select(`信任项目：${label}`, choices.map(choice => choice.label));
		const choice = choices.find(choice => choice.label === answer);
		if (!choice) return false;
		if (choice.updates.length) this.store.setMany(choice.updates);
		return choice.trusted;
	}
}
