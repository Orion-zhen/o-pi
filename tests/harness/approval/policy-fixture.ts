import "./fixture.ts";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach } from "vitest";
import { localApprovalPaths } from "../../helpers/approval-paths.ts";
import { hostSite } from "../../../src/harness/workspace/site.ts";
import { loadApprovalGateConfig } from "../../../src/harness/approval/config.ts";
import { buildBashApprovalRequest } from "../../../src/harness/approval/request/bash/parse.ts";
import { resolvePathGlobs } from "../../../src/harness/approval/rules/path-match.ts";
import { evaluateGatePolicy } from "../../../src/harness/approval/rules/policy.ts";
import { SessionApprovalStore } from "../../../src/harness/approval/rules/store.ts";
import type { ApprovalGateConfig, ApprovalRequest } from "../../../src/harness/approval/types.ts";
import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";

export const commandCwd = path.join(path.parse(process.cwd()).root, "workspace", "project").replaceAll("\\", "/");

export function bashRequest(command: string, env: NodeJS.ProcessEnv = {}, cwd = commandCwd) {
	return buildBashApprovalRequest(command, { command, cwd, env }, { runtime: localApprovalPaths });
}

export function usePolicyFixture() {
	const temp = useTempDir("o-pi-approval-policy-");
	const configPath = () => path.join(temp.path, "approval.jsonc");
	let config: ApprovalGateConfig;
	preserveEnv("PI_APPROVAL_GATE_CONFIG");
	beforeEach(async () => {
		process.env.PI_APPROVAL_GATE_CONFIG = configPath();
		config = await loadApprovalGateConfig(hostSite);
	});
	return {
		get config() { return config; },
		async loadOverrides(tools: Record<string, unknown>) {
			await writeFile(configPath(), JSON.stringify({ tools }));
			return loadApprovalGateConfig(hostSite);
		},
		decide(request: ApprovalRequest, policy = config) {
			return evaluateGatePolicy(request, policy, new SessionApprovalStore());
		},
		withPathFact(glob: string, action: "ask" | "deny" = "deny") {
			const policy = structuredClone(config);
			const path_globs = resolvePathGlobs([glob], "path", { paths: hostSite.paths, homeDirectory: hostSite.homeDirectory, bindings: [] });
			policy.tools.shell.facts.protected = { path_globs, commands: [], action, reason: "protected" };
			return policy;
		},
	};
}
