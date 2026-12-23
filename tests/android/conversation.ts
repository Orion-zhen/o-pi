import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { fileTurns, startAndroidModel, type Turn } from "./model.ts";

const app = "dev.opi.android.conversation";
const apk = "android/app/build/outputs/apk";
const run = promisify(execFile);
const adb = async (...args: string[]) => (await run("adb", args, { timeout: 120_000 })).stdout.trim();
const sample = randomUUID();
const turns: Turn[] = [
	["user", "分段对话", { text: "", chunks: ["手机", "正在", "分段", "回复。"], intervalMs: 650 }],
	["user", "中断生成", { text: "", chunks: ["开始生成", "不应显示"], intervalMs: 3000 }],
	["user", "再次发送", { text: "停止后发送成功。" }],
	["user", "断开连接", { disconnect: true }],
	["user", "恢复连接", { text: "连接已恢复。" }],
	["user", "重启后发送", { text: "已读取历史和配置。" }],
	["user", "检查 Bash", { tool: "bash", args: { command: "pwd" } }],
	["tool", "Bash not found", { text: "Bash 不可用。" }],
	...fileTurns(sample),
];
const model = await startAndroidModel(turns);

async function instrument(method: string, port: string) {
	const output = await adb("shell", "am", "instrument", "-w", "-e", "class", `dev.opi.android.ConversationTest#${method}`,
		"-e", "port", port, "-e", "sample", sample, `${app}.test/androidx.test.runner.AndroidJUnitRunner`);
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
	assert.ok(model.requests.at(-1)?.messages.some(m => m.role === "assistant" && JSON.stringify(m.content).includes("连接已恢复。")));
	await adb("shell", "am", "force-stop", "--user", "current", app);
	await instrument("files", port);
	assert.equal(model.requests.length, turns.length);
} finally {
	await Promise.all([
		model.close(),
		port && adb("reverse", "--remove", `tcp:${port}`),
		...installed.map(id => adb("uninstall", "--user", "current", id)),
	]);
}
