import { join } from "node:path";
import { readStoredCredential } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { FileCredentials } from "../../src/harness/models/auth/credentials.ts";
import { AuthStorage } from "./upstream.ts";
import { directions, usePiWorkspace } from "./workspace.ts";

const workspace = usePiWorkspace();

it.each(directions)("auth.json: $first 保存凭据，$second 轮换 OAuth，保留原始密钥引用", async ({ first, second }) => {
	const stores = { Pi: AuthStorage.create(), opi: new FileCredentials(join(workspace.agentDir, "auth.json")) };
	const key = { type: "api_key", key: "${TEST_KEY}", env: { TEST_KEY: "fixture" } } as const;
	const token = { type: "oauth", access: "old", refresh: "refresh", expires: 100, accountId: "test" } as const;
	await stores[first].modify("gateway", async () => key);
	await stores[first].modify("login", async () => token);
	expect(await stores[second].read("gateway")).toEqual({ ...key, key: "fixture" });
	expect(await stores[second].read("login")).toEqual(token);
	const rotated = { ...token, access: "renewed", refresh: "next", expires: 200 };
	await stores[second].modify("login", async current => {
		expect(current).toEqual(token);
		return rotated;
	});
	expect(await stores[first].read("login")).toEqual(rotated);
	await stores[first].delete("login");
	expect(await stores[second].read("login")).toBeUndefined();
	expect(readStoredCredential("gateway")).toEqual(key);
});
