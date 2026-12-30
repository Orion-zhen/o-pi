import "./fixture.ts";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach } from "vitest";
import { localApprovalPaths } from "../../../helpers/approval-paths.ts";
import { hostSite } from "../../../../src/harness/workspace/site.ts";
import { loadApprovalGateConfig } from "../../../../src/harness/tools/approval/config.ts";
import { buildBashApprovalRequest } from "../../../../src/harness/tools/approval/request/bash/parse.ts";
import { buildPowerShellApprovalRequest } from "../../../../src/harness/tools/approval/request/powershell/parse.ts";
import { resolvePathGlobs } from "../../../../src/harness/tools/approval/rules/path-match.ts";
import { evaluateGatePolicy } from "../../../../src/harness/tools/approval/rules/policy.ts";
import { SessionApprovalStore } from "../../../../src/harness/tools/approval/rules/store.ts";
import type { ApprovalGateConfig, ApprovalRequest, ShellApprovalRequest } from "../../../../src/harness/tools/approval/types.ts";
import type { ShellName } from "../../../../src/harness/tools/shell/runtime/platform.ts";
import { useTempDir, useTestConfigs } from "../../../helpers/lifecycle.ts";

export const commandCwd = path.join(path.parse(process.cwd()).root, "workspace", "project").replaceAll("\\", "/");
export const askPush = { kind: "ask", items: [{ unit: { target: { value: "git push" } } }] };
export const denyCredential = { kind: "deny", rule_name: "credential.read" };

export function shellRequest(shell: ShellName, command: string, cwd: string, env: NodeJS.ProcessEnv = {}, source = command) {
	const call = { command, cwd, env };
	return shell === "bash" ? buildBashApprovalRequest(source, call, { runtime: localApprovalPaths })
		: buildPowerShellApprovalRequest(source, call, localApprovalPaths);
}

export function bashRequest(command: string, env: NodeJS.ProcessEnv = {}, cwd = commandCwd) {
	return shellRequest("bash", command, cwd, env);
}

export function useApprovalConfig() {
	const configFile = useTestConfigs();
	const writeGate = (config: Record<string, unknown>) => writeFile(configFile("approval-gate"), JSON.stringify(config));
	const setTools = (tools: Record<string, unknown>) => writeGate({ tools });
	const setShellFacts = (facts: Record<string, unknown>) => setTools({ shell: { facts } });
	return { configFile, writeGate, setTools, setShellFacts };
}

export function useShellPolicy(prefix: string) {
	const temp = useTempDir(prefix);
	const { setTools, setShellFacts } = useApprovalConfig();
	let store: SessionApprovalStore;
	beforeEach(() => { store = new SessionApprovalStore(); });

	function request(shell: ShellName, command: string, env?: NodeJS.ProcessEnv, source?: string) {
		return shellRequest(shell, command, temp.path, env, source);
	}
	async function evaluate(request: ShellApprovalRequest) {
		return evaluateGatePolicy(request, await loadApprovalGateConfig(hostSite), store);
	}
	async function decide(shell: ShellName, command: string, env?: NodeJS.ProcessEnv) {
		return evaluate(await request(shell, command, env));
	}
	return {
		temp, setTools, setShellFacts, request, evaluate, decide,
		get store() { return store; },
		powershell: (command: string, env?: NodeJS.ProcessEnv) => decide("powershell", command, env),
	};
}

export function usePolicyFixture() {
	const { setTools } = useApprovalConfig();
	let config: ApprovalGateConfig;
	beforeEach(async () => {
		config = await loadApprovalGateConfig(hostSite);
	});
	return {
		get config() { return config; },
		async loadOverrides(tools: Record<string, unknown>) {
			await setTools(tools);
			return loadApprovalGateConfig(hostSite);
		},
		decide(request: ApprovalRequest, policy = config) {
			return evaluateGatePolicy(request, policy, new SessionApprovalStore());
		},
		withPathFact(glob: string, action: "ask" | "deny" = "deny") {
			const policy = structuredClone(config);
			const { paths, homeDirectory, agentDirectory } = hostSite;
			const path_globs = resolvePathGlobs([glob], { paths, homeDirectory, agentDirectory, bindings: [] });
			policy.tools.shell.facts.protected = { path_globs, commands: [], action, reason: "protected" };
			return policy;
		},
	};
}
