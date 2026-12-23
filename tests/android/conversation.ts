import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { startModelServer, type ModelResponse } from "../helpers/model-server.ts";

const app = "dev.opi.android.conversation";
const apk = "android/app/build/outputs/apk";
const run = promisify(execFile);
const adb = async (...args: string[]) => (await run("adb", args, { timeout: 120_000 })).stdout.trim();
const turns: [string, ModelResponse][] = [
	["分段对话", { text: "", chunks: ["手机", "正在", "分段", "回复。"], intervalMs: 650 }],
	["中断生成", { text: "", chunks: ["开始生成", "不应显示"], intervalMs: 3000 }],
	["再次发送", { text: "停止后发送成功。" }],
	["断开连接", { disconnect: true }],
	["恢复连接", { text: "连接已恢复。" }],
	["重启后发送", { text: "已读取历史和配置。" }],
];
let received = 0;
const model = await startModelServer(({ model, messages }, headers) => {
	assert.equal(model, "test");
	assert.ok(headers.authorization === "Bearer fixture", "模型请求缺少测试凭据");
	const turn = turns[received];
	assert.ok(turn, "收到多余的请求");
	const [prompt, reply] = turn;
	const message = messages.at(-1);
	assert.equal(message?.role, "user");
	assert.ok(JSON.stringify(message.content).includes(prompt), `期望收到: ${prompt}`);
	if (prompt === "重启后发送") assert.ok(messages.some(m => m.role === "assistant" && JSON.stringify(m.content).includes("连接已恢复。")));
	received++;
	return reply;
});

async function instrument(method: string, port: string) {
	const output = await adb("shell", "am", "instrument", "-w", "-e", "class", `dev.opi.android.ConversationTest#${method}`,
		"-e", "port", port, `${app}.test/androidx.test.runner.AndroidJUnitRunner`);
	if (!output.includes("OK (1 test)")) throw new Error(output);
	console.log(`ConversationTest#${method} 通过`);
}

const installed: string[] = [];
let port: string | undefined;
try {
	for (const [id, file] of [[app, "conversation/app-conversation.apk"], [`${app}.test`, "androidTest/conversation/app-conversation-androidTest.apk"]] as const) {
		const output = await adb("install", "-R", "-t", "--user", "current", `${apk}/${file}`);
		assert.match(output, /Success/);
		installed.push(id);
	}
	port = await adb("reverse", "tcp:0", `tcp:${new URL(model.url).port}`);
	assert.match(port, /^\d+$/);
	await instrument("conversation", port);
	await adb("shell", "am", "force-stop", "--user", "current", app);
	await instrument("history", port);
	assert.equal(received, turns.length);
	assert.equal(model.requests.length, turns.length);
} finally {
	await Promise.all([
		model.close(),
		port && adb("reverse", "--remove", `tcp:${port}`),
		...installed.map(id => adb("uninstall", "--user", "current", id)),
	]);
}
