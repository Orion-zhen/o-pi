import { WorkspaceSettings } from "../../../../src/harness/session/settings/workspace.ts";
import { ProjectTrust } from "../../../../src/harness/workspace/trust/project.ts";

export function openSettings(cwd: string, trusted = true) {
	const { signal } = new AbortController();
	const trust = new ProjectTrust(new Map(), async () => trusted ? "仅本次信任" : "仅本次不信任", signal);
	return WorkspaceSettings.open(cwd, trust, signal);
}
