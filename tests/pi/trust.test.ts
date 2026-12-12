import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore as PiTrust } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { ProjectTrustStore } from "../../src/harness/workspace/trust/store.ts";
import { directions, usePiWorkspace } from "./workspace.ts";

const workspace = usePiWorkspace();

it.each(directions)("trust.json: $first 授信，$second 拒绝子目录，撤销后恢复继承", async ({ first, second }) => {
	const { agentDir, cwd } = workspace;
	const child = join(cwd, "child");
	await mkdir(child);
	const stores = { Pi: new PiTrust(agentDir), opi: new ProjectTrustStore(agentDir) };
	stores[first].setMany([{ path: cwd, decision: true }]);
	expect(stores[second].get(child)).toBe(true);
	stores[second].setMany([{ path: child, decision: false }]);
	expect(stores[first].get(child)).toBe(false);
	expect(stores[first].get(cwd)).toBe(true);
	stores[first].setMany([{ path: child, decision: null }]);
	expect(stores[second].get(child)).toBe(true);
	stores[second].setMany([{ path: cwd, decision: null }]);
	expect(stores[first].get(child)).toBeNull();
});
