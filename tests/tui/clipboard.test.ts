import { setTimeout as delay } from "node:timers/promises";
import { StdinBuffer } from "@earendil-works/pi-tui";
import { createCanvas } from "@napi-rs/canvas";
import { expect, it, vi } from "vitest";
import { storeSession } from "../helpers/session-fixture.ts";
import { agentDir, click, cwd, host, model, screen, shown, terminal, ui } from "./helpers.ts";

const png = createCanvas(3, 3).toBuffer("image/png");

function readClipboard() {
	const write = vi.spyOn(terminal, "write");
	terminal.input("\x16");
	const request = write.mock.calls.flat().findLast(data => data.startsWith("\x1b]5522;type=read:"));
	write.mockRestore();
	const match = request?.match(/:id=([^;]+);([^\x1b]+)\x1b\\$/);
	if (!match) throw new Error("未请求终端剪贴板");
	expect(Buffer.from(match[2] ?? "", "base64").toString().split(" ")).toContain("image/png");
	return (status: string, data?: Buffer, type = "image/png") => {
		const payload = data ? `:mime=${Buffer.from(type).toString("base64")};${data.toString("base64")}` : "";
		return `\x1b]5522;type=read:status=${status}:id=${match[1]}${payload}\x1b\\`;
	};
}

function paste() {
	const frame = readClipboard();
	terminal.input(frame("OK"));
	terminal.input(frame("DATA", png));
	terminal.input(frame("DONE"));
}

it("SSH 延迟分片不进入正文，独立解码各块，剪贴板的多个格式只发送一张图片", async () => {
	await host.start(cwd);
	await shown("就绪");
	terminal.input("\x1b[200~看图\x1b[201~");
	const frame = readClipboard();
	terminal.input("\r"); // 图片尚未返回，不能只发正文。
	const stdin = new StdinBuffer();
	stdin.on("data", terminal.input);
	const first = frame("DATA", png.subarray(0, 7));
	stdin.process(frame("OK") + first.slice(0, -6));
	await delay(100);
	const second = frame("DATA", png.subarray(7));
	stdin.process(first.slice(-6) + second.slice(0, 1));
	await delay(100);
	stdin.process(second.slice(1, -1));
	await delay(100);
	stdin.process(second.slice(-1) + frame("DATA", png, "image/jpeg") + frame("DONE"));
	stdin.destroy();
	ui.renderNow();
	expect(screen().join("\n")).toContain("[图片 1]");
	terminal.input("\r");
	await shown("已收到问题");
	expect(model.requests[0]?.messages.at(-1)?.content).toEqual([
		{ type: "text", text: "看图" }, { type: "image_url", image_url: { url: `data:image/png;base64,${png.toString("base64")}` } },
	]);
});

it("可移除附件，纯图片发送超过八张，发送后清空", async () => {
	await host.start(cwd);
	await shown("就绪");
	paste();
	await click("[图片 1]");
	for (let i = 0; i < 11; i++) paste();
	terminal.input("\x7f");
	await click("[图片 8]");
	ui.renderNow();
	expect(screen().join("\n")).toContain("[图片 9]");
	expect(screen().join("\n")).not.toContain("[图片 10]");
	terminal.input("\r");
	await shown("已收到问题");
	expect(JSON.stringify(model.requests[0]?.messages.at(-1)?.content).match(/data:image\/png/g)).toHaveLength(9);
	expect(screen().join("\n")).not.toContain("[图片 9]");
});

it("清空时取消读取，忽略迟到回复，拒绝授权后仍可继续编辑和粘贴", async () => {
	await host.start(cwd);
	await shown("就绪");
	const late = readClipboard();
	terminal.input("\x03");
	terminal.type("正文");
	const denied = readClipboard();
	terminal.input(late("OK"));
	terminal.input(late("DATA", png));
	terminal.input(late("DONE"));
	terminal.input(denied("EPERM"));
	await shown("拒绝");
	paste();
	ui.renderNow();
	expect(screen().join("\n")).toContain("正文");
	expect(screen().join("\n")).toContain("[图片 1]");
	expect(screen().join("\n")).not.toContain("[图片 2]");
});

it("切换会话隔离图片草稿，提交被拒绝后恢复图文", async () => {
	await storeSession({ cwd, agentDir, provider: "tui-fixture", name: "上次对话" });
	await host.start(cwd);
	await click("上次对话");
	await shown("历史回复");
	terminal.input("\x1b");
	terminal.type("!pwd");
	paste();
	await click("新建会话");
	await shown("未命名会话");
	expect(screen().join("\n")).not.toContain("[图片 1]");
	await click("上次对话");
	await shown("[图片 1]");
	expect(screen().join("\n")).toContain("!pwd");
	terminal.input("\r");
	await shown("命令不支持附件");
	terminal.input("\x1b");
	await shown("!pwd");
	expect(screen().join("\n")).toContain("[图片 1]");
});
