import { realpathSync } from "node:fs";
import path from "node:path";
import { getAgentDir } from "../session/paths.ts";
import { hasTrustRequiringProjectResources, ProjectTrustStore, type ProjectTrustUpdate } from "./trust-store.ts";
import { hasRemoteSessionResources } from "../project-resources/trust.ts";
import type { RemoteWorkspace } from "../remote-workspaces/workspace.ts";

interface TrustOption {
	label: string;
	trusted: boolean;
	updates: ProjectTrustUpdate[];
}

export class ProjectTrust {
	private store = new ProjectTrustStore(getAgentDir());

	constructor(private decisions: Map<string, boolean>, private select: (title: string, choices: string[]) => Promise<string | undefined>, private signal: AbortSignal, private remote?: RemoteWorkspace) {}

	/** undefined 表示需要进入信任流程。空项目的隐式决定不缓存。 */
	async known(cwd: string): Promise<boolean | undefined> {
		const cached = this.decisions.get(cwd);
		if (cached !== undefined) return cached;
		const required = this.remote ? hasRemoteSessionResources(cwd, "host") || await this.remote.hasTrustResources() : hasTrustRequiringProjectResources(cwd);
		if (!required) return this.store.get(cwd) ?? true;
	}

	async decide(cwd: string, policy: "ask" | "always" | "never") {
		this.signal.throwIfAborted();
		const trusted = this.store.get(cwd) ?? (policy === "ask" ? await this.ask(cwd) : policy === "always");
		this.signal.throwIfAborted();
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
		const answer = await this.select(`信任项目：${label}`, choices.map(choice => choice.label));
		this.signal.throwIfAborted();
		const choice = choices.find(choice => choice.label === answer);
		if (!choice) return false;
		if (choice.updates.length) this.store.setMany(choice.updates);
		return choice.trusted;
	}
}
