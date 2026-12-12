import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { McpOAuthCredentialStore } from "../../src/harness/tools/mcp/client/oauth.ts";
import { McpOAuthCredentialStore as PiStore } from "./upstream.ts";
import { directions, usePiWorkspace } from "./workspace.ts";

const workspace = usePiWorkspace();
const serverUrl = "https://example.test/mcp";

it.each(directions)("mcp-auth.json: $first 迁移旧 URL 键，$second 更新令牌，同地址账号互不影响", async ({ first, second }) => {
	const legacy = { serverUrl, tokens: { access_token: "old", token_type: "Bearer", refresh_token: "refresh" } };
	await writeFile(join(workspace.agentDir, "mcp-auth.json"), JSON.stringify({ [serverUrl]: legacy }), { mode: 0o600 });
	const stores = { Pi: new PiStore(), opi: new McpOAuthCredentialStore() };
	const origin = stores[first].forServer("my-docs", serverUrl);
	expect(await origin.load()).toEqual(legacy);
	expect(await stores[second].forServer("other", serverUrl).load()).toBeUndefined();
	const peer = stores[second].forServer("my-docs", serverUrl);
	expect(await peer.load()).toEqual(legacy);
	const updated = { serverUrl, tokens: { ...legacy.tokens, access_token: "renewed" }, tokensExpireAt: 123456 };
	await peer.save(updated);
	expect(await origin.load()).toEqual(updated);
	await stores[first].forServer("other", serverUrl).save(legacy);
	expect(stores[first].remove("my-docs", serverUrl)).toBe(true);
	expect(await peer.load()).toBeUndefined();
	expect(stores[second].tokens("other", serverUrl)).toEqual(legacy.tokens);
});
