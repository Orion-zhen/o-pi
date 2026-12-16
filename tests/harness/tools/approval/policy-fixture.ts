import "./fixture.ts";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach } from "vitest";
import { localApprovalPaths } from "../../../helpers/approval-paths.ts";
import { hostSite } from "../../../../src/harness/workspace/site.ts";
import { loadApprovalGateConfig } from "../../../../src/harness/tools/approval/config.ts";
import { buildBashApprovalRequest } from "../../../../src/harness/tools/approval/request/bash/parse.ts";
import { resolvePathGlobs } from "../../../../src/harness/tools/approval/rules/path-match.ts";
import { evaluateGatePolicy } from "../../../../src/harness/tools/approval/rules/policy.ts";
import { SessionApprovalStore } from "../../../../src/harness/tools/approval/rules/store.ts";
import type { ApprovalGateConfig, ApprovalRequest } from "../../../../src/harness/tools/approval/types.ts";
import { useTestConfigs } from "../../../helpers/lifecycle.ts";

export const commandCwd = path.join(path.parse(process.cwd()).root, "workspace", "project").replaceAll("\\", "/");

export function bashRequest(command: string, env: NodeJS.ProcessEnv = {}, cwd = commandCwd) {
	return buildBashApprovalRequest(command, { command, cwd, env }, { runtime: localApprovalPaths });
}

export function usePolicyFixture() {
	const configFile = useTestConfigs();
	let config: ApprovalGateConfig;
	beforeEach(async () => {
		config = await loadApprovalGateConfig(hostSite);
	});
	return {
		get config() { return config; },
		async loadOverrides(tools: Record<string, unknown>) {
			await writeFile(configFile("approval-gate"), JSON.stringify({ tools }));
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
