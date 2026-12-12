import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDiscordRpc } from "../../../../../src/harness/integrations/discord-presence/coordinator/transport.ts";

const sdk = vi.hoisted(() => ({ create: vi.fn(), login: vi.fn(), destroy: vi.fn(), setActivity: vi.fn(), clearActivity: vi.fn() }));
vi.mock("@xhayper/discord-rpc", () => ({ Client: sdk.create }));

function setup() {
	const client = Object.assign(new EventEmitter(), {
		login: sdk.login.mockResolvedValue(undefined), destroy: sdk.destroy.mockResolvedValue(undefined),
		user: { setActivity: sdk.setActivity, clearActivity: sdk.clearActivity },
	});
	sdk.create.mockImplementation(function () { return client; });
	return client;
}

afterEach(() => { vi.resetAllMocks(); vi.useRealTimers(); });

const applicationId = "123456789012345678";

describe("Discord RPC 连接", () => {
	it("登录后才能发布，底层断线通知连接的所有者", async () => {
		const client = setup();
		const disconnected = vi.fn();
		const connection = await openDiscordRpc(applicationId, disconnected);
		expect(sdk.create).toHaveBeenCalledWith({ clientId: applicationId, transport: { type: "ipc" } });
		expect(sdk.login).toHaveBeenCalledOnce();
		const activity = { details: "Thinking", instance: false } as const;
		await connection.setActivity(activity);
		await connection.clearActivity();
		expect(sdk.setActivity).toHaveBeenCalledWith(activity);
		expect(sdk.clearActivity).toHaveBeenCalledOnce();
		client.emit("disconnected");
		expect(disconnected).toHaveBeenCalledWith(connection);
	});

	it("登录失败时销毁未交给调用方的 client", async () => {
		setup();
		sdk.login.mockRejectedValue(new Error("Discord unavailable"));
		await expect(openDiscordRpc(applicationId, vi.fn())).rejects.toThrow("Discord unavailable");
		expect(sdk.destroy).toHaveBeenCalledOnce();
	});

	it("发送无响应会超时，主动关闭不报告意外断线", async () => {
		vi.useFakeTimers();
		const client = setup();
		sdk.setActivity.mockReturnValue(new Promise<void>(() => {}));
		const disconnected = vi.fn();
		const connection = await openDiscordRpc(applicationId, disconnected);
		const timeout = expect(connection.setActivity({ instance: false })).rejects.toThrow("timed out");
		await vi.advanceTimersByTimeAsync(2_000);
		await timeout;
		await connection.close();
		client.emit("disconnected");
		expect(disconnected).not.toHaveBeenCalled();
		expect(sdk.destroy).toHaveBeenCalledOnce();
	});
});
