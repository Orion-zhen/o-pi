import { spawn } from "node:child_process";
import { once } from "node:events";
import { createConnection } from "node:net";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DiscordPresenceCoordinatorClient } from "../../../../../src/harness/integrations/discord-presence/coordinator/client.ts";
import { isServerMessage, readCoordinatorMessages, writeCoordinatorMessage } from "../../../../../src/harness/integrations/discord-presence/coordinator/protocol.ts";
import { createPresenceCoordinatorServer } from "../../../../../src/harness/integrations/discord-presence/coordinator/server.ts";
import * as endpointModule from "../../../../../src/harness/integrations/discord-presence/coordinator/endpoint.ts";
import { DiscordCoordinatorOutput } from "../../../../../src/harness/integrations/discord-presence/coordinator/output.ts";
import { useTempDir } from "../../../../helpers/lifecycle.ts";
import { coordinatedConfig } from "../fixtures.ts";

vi.mock("node:child_process", async (importOriginal) => ({
	...await importOriginal<typeof import("node:child_process")>(),
	spawn: vi.fn(() => ({ on() {}, unref() {} })),
}));

const temp = useTempDir("o-pi-discord-presence-coordinator-");
const clients: DiscordPresenceCoordinatorClient[] = [];
const output = DiscordCoordinatorOutput.prototype;
let endpoint: string;

beforeEach(() => {
	endpoint = process.platform === "win32"
		? `\\\\.\\pipe\\o-pi-discord-presence-test-${path.basename(temp.path)}`
		: path.join(temp.path, "coordinator.sock");
	vi.spyOn(endpointModule, "defaultCoordinatorEndpoint").mockReturnValue(endpoint);
	vi.spyOn(output, "show").mockImplementation(() => {});
	vi.spyOn(output, "hide").mockResolvedValue(undefined);
	vi.spyOn(output, "getStatus").mockReturnValue("connected");
});

afterEach(async () => {
	await Promise.all(clients.splice(0).map(client => client.deactivate()));
	vi.mocked(spawn).mockReset();
	vi.restoreAllMocks();
});

function client(): DiscordPresenceCoordinatorClient {
	const client = new DiscordPresenceCoordinatorClient();
	clients.push(client);
	return client;
}

async function startServer() {
	const server = createPresenceCoordinatorServer({ endpoint, onEmpty: () => {} });
	await server.listen();
	return server;
}

const activity = (details: string, startTimestamp: number) => ({ details, startTimestamp, instance: false } as const);
const displayed = () => vi.mocked(output.show).mock.lastCall?.[0];

it("展示最近活跃会话，退出后恢复另一会话及共享起点", async () => {
	await using _server = await startServer();
	const a = client(), b = client();
	await a.activate(coordinatedConfig(), 100, activity("Thinking", 100));
	await vi.waitFor(() => expect(displayed()?.activity).toEqual(activity("Thinking", 100)));
	await b.activate(coordinatedConfig(), 200, activity("Reading main.ts", 200));
	await vi.waitFor(() => expect(displayed()?.activity).toEqual(activity("Reading main.ts", 100)));
	a.request(activity("Editing README.md", 100));
	await vi.waitFor(() => expect(displayed()?.activity.details).toBe("Editing README.md"));
	await a.deactivate();
	await vi.waitFor(() => expect(displayed()?.activity).toEqual(activity("Reading main.ts", 100)));
	const reloaded = coordinatedConfig("223456789012345678");
	await b.activate(reloaded, 200, activity("Reading main.ts", 200));
	await vi.waitFor(() => expect(displayed()).toEqual({ config: reloaded, activity: activity("Reading main.ts", 100) }));
});

it("剩余会话没有订阅当前活动时隐藏输出，进入订阅的活动后恢复展示", async () => {
	await using _server = await startServer();
	const a = client(), b = client();
	await a.activate(coordinatedConfig(), 100, activity("Thinking", 100));
	await vi.waitFor(() => expect(a.getStatus()).toBe("connected"));
	await b.activate(coordinatedConfig(), 200);
	await vi.waitFor(() => expect(b.getStatus()).toBe("connected"));
	await a.deactivate();
	await vi.waitFor(() => expect(output.hide).toHaveBeenCalledOnce());
	b.request({ details: "Waiting for input", instance: false });
	await vi.waitFor(() => expect(displayed()?.activity).toEqual({ details: "Waiting for input", instance: false }));
});

it("协调进程重启后重新注册最近活动，保留已退出会话的计时起点", async () => {
	const a = client(), b = client();
	{
		await using _first = await startServer();
		await a.activate(coordinatedConfig(), 100);
		await vi.waitFor(() => expect(a.getStatus()).toBe("connected"));
		await b.activate(coordinatedConfig(), 200, activity("Idle", 200));
		b.request(activity("Running git", 200));
		await vi.waitFor(() => expect(b.getStatus()).toBe("connected"));
		await a.deactivate();
	}
	vi.mocked(output.show).mockClear();
	await using _replacement = await startServer();
	await vi.waitFor(() => expect(displayed()?.activity).toEqual(activity("Running git", 100)));
});

it("首个客户端按需启动守护进程，关闭后端点不再接受连接", async () => {
	const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
	vi.mocked(spawn).mockImplementation(actual.spawn);
	const participant = client();
	await participant.activate(coordinatedConfig(), 100);
	const peer = await vi.waitFor(async () => {
		const socket = createConnection(endpoint);
		await once(socket, "connect");
		return socket;
	}, { timeout: 5_000 });
	try {
		let groupStartedAt: number | undefined;
		readCoordinatorMessages(peer, message => { if (isServerMessage(message)) groupStartedAt = message.groupStartedAt; });
		writeCoordinatorMessage(peer, { type: "register", participantId: "peer", startedAt: 200, config: coordinatedConfig() });
		await vi.waitFor(() => expect(groupStartedAt).toBe(100));
	} finally {
		peer.destroy();
		await participant.deactivate();
	}
	await vi.waitFor(async () => {
		const probe = createConnection(endpoint);
		try { await expect(once(probe, "connect")).rejects.toMatchObject({ code: "ENOENT" }); }
		finally { probe.destroy(); }
	}, { timeout: 5_000 });
});
