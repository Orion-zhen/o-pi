import path from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { SessionCatalog } from "../../../src/host/catalog/session-catalog.ts";
import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";
import { storeSession } from "../../helpers/session-fixture.ts";

export const temp = useTempDir("opi-session-catalog-");
preserveEnv("PI_CODING_AGENT_DIR");
export let cwd: string;
export let agentDir: string;
export let catalog: SessionCatalog;
export const publish = vi.fn<ConstructorParameters<typeof SessionCatalog>[0]["publish"]>();
const errors = vi.fn<(error: unknown) => void>();
let scope: string[];

export function setScope(...paths: string[]) {
	scope = paths;
}

beforeEach(() => {
	cwd = path.join(temp.path, "project");
	agentDir = path.join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	setScope(cwd);
	publish.mockClear();
	errors.mockClear();
	catalog = new SessionCatalog({ publish, protectedWorkspaces: () => new Set([cwd]), scope: () => scope, reportError: errors });
});
afterEach(async () => {
	await catalog.dispose();
	expect(errors).not.toHaveBeenCalled();
});

export const store = (name: string, timestamp = Date.now()) => storeSession({ cwd, agentDir, provider: "test", name, timestamp });
