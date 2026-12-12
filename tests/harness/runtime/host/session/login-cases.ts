import { readDialogs } from "../read-snapshot.ts";
import { describe, expect, it } from "vitest";
import type { AppClient } from "../../../../../src/harness/runtime/host/client.ts";
import type { HostEvent } from "../../../../../src/harness/runtime/presentation/protocol/events.ts";
import { dispatchCurrent } from "../current-session.ts";

export function loginTests(context: () => { host: AppClient; events: HostEvent[] }) {
	describe("登录边界", () => {
		it.each(["cancelLogin", "input"])("%s 取消登录静默结束并释放交互状态", async (source) => {
			const { host, events } = context();
			const login = dispatchCurrent(host, { action: "login", provider: "gui-fixture", type: "api_key" });
			await expect.poll(() => readDialogs(host).length).toBe(1);
			const dialog = readDialogs(host)[0];
			if (!dialog) throw new Error("缺少凭据输入");
			await dispatchCurrent(host, source === "cancelLogin" ? { action: "cancelLogin" } : { action: "dialog", id: dialog.id, value: null });
			await expect(login).resolves.toBeUndefined();
			expect(readDialogs(host)).toEqual([]);
			expect(events.filter((event) => event.type === "auth").at(-1)).toEqual({ type: "auth", value: null });
			expect(events.filter((event) => event.type === "feedback")).toEqual([]);
		});

	});
}
