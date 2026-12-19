import { agentDir, host, events, dispatch } from "../app-fixture.ts";
import { join } from "node:path";
import { FileCredentials } from "../../../src/harness/models/auth/credentials.ts";
import { readDialogs } from "../read-snapshot.ts";
import { describe, expect, it } from "vitest";
import { singleDialog } from "../fixtures.ts";

describe("登录边界", () => {
	it("取消登录或关闭凭据输入均静默结束，重试成功才保存 API Key", async () => {
		const credentials = new FileCredentials(join(agentDir, "auth.json"));
		const login = () => dispatch({ action: "login", provider: "gui-fixture", type: "api_key" });
		for (const source of ["cancelLogin", "input"]) {
			const pending = login();
			const dialog = await singleDialog(host);
			await dispatch(source === "cancelLogin" ? { action: "cancelLogin" } : { action: "dialog", id: dialog.id, value: null });
			await pending;
			expect(await credentials.read("gui-fixture")).toBeUndefined();
			expect(readDialogs(host)).toEqual([]);
			expect(events.findLast(event => event.type === "auth")).toEqual({ type: "auth", value: null });
		}
		const retry = login();
		const input = await singleDialog(host);
		await dispatch({ action: "dialog", id: input.id, value: "secret" });
		await retry;
		expect(await credentials.read("gui-fixture")).toEqual({ type: "api_key", key: "secret" });
		expect(events.filter(event => event.type === "feedback")).toEqual([]);
	});
});
