import { assert, expect, it, onTestFinished, vi } from "vitest";
import { OPetClient } from "../../../../src/harness/integrations/o-pet/client.ts";
import { resolveOPetEndpoint } from "../../../../src/harness/integrations/o-pet/endpoint.ts";
import { listenForPet, usePetEndpoint } from "./fixtures.ts";

usePetEndpoint();

const hello = { type: "hello", sessionId: "session", clientId: expect.any(String) };
const toolCallId = "build-1";
const started = { type: "tool_started", toolCallId, toolName: "bash" } as const;
const progress = { type: "tool_progressed", toolCallId } as const;

function startClient() {
	const endpoint = resolveOPetEndpoint();
	assert.isDefined(endpoint);
	const client = new OPetClient("session", endpoint);
	onTestFinished(() => client.shutdown());
	return client;
}

async function reportBuildProgress(client: OPetClient, messages: unknown[]) {
	const report = () => client.publish(progress);
	const updates = setInterval(report, 1_500);
	try {
		report();
		await vi.waitFor(() => expect(messages).toContainEqual({ type: "event", event: progress }), { timeout: 4_000 });
	} finally { clearInterval(updates); }
}

it("桌宠晚启动，握手后按序收到会话开始和工具进度", async () => {
	const client = startClient();
	client.publish({ type: "agent_started" });
	client.publish({ type: "turn_started" });
	client.publish(started);
	const { messages } = await listenForPet();
	await reportBuildProgress(client, messages);
	expect(messages.slice(0, 5)).toEqual([
		hello, { type: "event", event: { type: "agent_started" } }, { type: "event", event: { type: "turn_started" } },
		{ type: "event", event: started }, { type: "event", event: progress },
	]);
});

it("工具执行期间桌宠重启，后续进度触发重连并继续报告工具结果", async () => {
	const first = await listenForPet();
	const client = startClient();
	client.publish(started);
	await vi.waitFor(() => expect(first.messages).toEqual([hello, { type: "event", event: started }]));
	await first.stop();

	const restarted = await listenForPet();
	await reportBuildProgress(client, restarted.messages);
	expect(restarted.messages.slice(0, 2)).toEqual([first.messages[0], { type: "event", event: progress }]);
	const finished = { type: "tool_finished", toolCallId, outcome: "success" } as const;
	client.publish(finished);
	client.shutdown();
	await vi.waitFor(() => expect(restarted.messages.slice(-2)).toEqual([{ type: "event", event: finished }, { type: "goodbye" }]));
});
