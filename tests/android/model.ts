import assert from "node:assert/strict";
import { startModelServer, type ModelResponse } from "../helpers/model-server.ts";

export type Turn = [role: "user" | "tool", expected: string, reply: ModelResponse];

export function fileTurns(sample: string): Turn[] {
	const write = { tool: "write", args: { path: "结果.txt", content: `核对完成\n${sample}` } };
	return [
		["user", "读取输入并写入结果", { tool: "read", args: { path: "输入.txt" } }],
		["tool", `私有输入：${sample}`, write],
		["tool", "User denied this tool call.", { text: "已拒绝写入。" }],
		["user", "再次请求写入", write],
		["tool", '<write path="结果.txt"/>', { tool: "bash", args: { command: "test -s 结果.txt && echo 文件非空" } }],
		["tool", "文件非空", { text: "已写入结果。" }],
	];
}

export function startAndroidModel(turns: Turn[]) {
	let received = 0;
	return startModelServer(({ model, messages, tools }, headers) => {
		assert.equal(model, "test");
		assert.ok(headers.authorization === "Bearer fixture", "模型请求缺少测试凭据");
		const turn = turns[received];
		assert.ok(turn, "收到多余的请求");
		const [role, expected, reply] = turn;
		const message = messages.at(-1);
		assert.equal(message?.role, role);
		const content = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
		assert.ok(content.includes(expected), `期望收到 ${role}: ${expected}，实际收到: ${content}`);
		if ("tool" in reply) assert.ok(tools?.some(t => t.function.name === reply.tool), `缺少工具: ${reply.tool}`);
		received++;
		return reply;
	});
}
