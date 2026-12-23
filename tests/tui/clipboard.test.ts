import { setTimeout as delay } from "node:timers/promises";
import { StdinBuffer } from "@earendil-works/pi-tui";
import { createCanvas } from "@napi-rs/canvas";
import { expect, it } from "vitest";
import { storeSession } from "../helpers/session-fixture.ts";
import { agentDir, click, cwd, hidden, model, screen, shown, start, terminal } from "./helpers.ts";

const png = createCanvas(3, 3).toBuffer("image/png");

function readClipboard() {
	terminal.input("\x16");
	const request = terminal.writes.findLast(data => data.startsWith("\x1b]5522;type=read:"));
	const match = request?.match(/:id=([^;]+);([^\x1b]+)\x1b\\$/);
	if (!match) throw new Error("未请求终端剪贴板");
	expect(Buffer.from(match[2] ?? "", "base64").toString().split(" ")).toContain("image/png");
	return (status: string, data?: Buffer, type = "image/png") => {
		const payload = data ? `:mime=${Buffer.from(type).toString("base64")};${data.toString("base64")}` : "";
		return `\x1b]5522;type=read:status=${status}:id=${match[1]}${payload}\x1b\\`;
	};
}

function paste(data = png) {
	const frame = readClipboard();
	terminal.input(frame("OK"));
	terminal.input(frame("DATA", data));
	terminal.input(frame("DONE"));
}

it("SSH 延迟分片不进入正文，独立解码各块，剪贴板的多个格式只发送一张图片", async () => {
	await start();
	terminal.input("\x1b[200~看图\x1b[201~");
	const frame = readClipboard();
	terminal.input("\r"); // 图片尚未返回，不能只发正文。
	const stdin = new StdinBuffer();
	stdin.on("data", terminal.input);
	const first = frame("DATA", png.subarray(0, 7));
	stdin.process(frame("OK") + first.slice(0, -6));
	await delay(100);
	stdin.process(first.slice(-6) + frame("DATA", png.subarray(7)));
	stdin.process(frame("DATA", createCanvas(3, 3).toBuffer("image/jpeg"), "image/jpeg") + frame("DONE"));
	stdin.destroy();
	await shown("[图片 1]");
	terminal.input("\r");
	await shown("已收到问题");
	expect(model.requests[0]?.messages.at(-1)?.content).toEqual([
		{ type: "text", text: "看图" }, { type: "image_url", image_url: { url: `data:image/png;base64,${png.toString("base64")}` } },
	]);
});

it("退格移除末图、点击移除首图，只发送保留的图片并清空附件", async () => {
	const kept = createCanvas(4, 4).toBuffer("image/png");
	await start();
	paste();
	paste(kept);
	paste();
	terminal.input("\x7f");
	await shown("[图片 2]");
	await click("[图片 1]");
	await hidden("[图片 2]");
	terminal.input("\r");
	await shown("已收到问题");
	expect(model.requests[0]?.messages.at(-1)?.content).toEqual([
		{ type: "image_url", image_url: { url: `data:image/png;base64,${kept.toString("base64")}` } },
	]);
	expect(screen().join("")).not.toContain("[图片 1]");
});

it("清空时取消读取，忽略迟到回复，拒绝授权后仍可继续编辑和粘贴", async () => {
	await start();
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
	await shown("[图片 1]");
	expect(screen().join("\n")).toContain("正文");
	expect(screen().join("\n")).not.toContain("[图片 2]");
});

it("切回会话恢复图片草稿，Shell 命令拒绝附件时保留图文", async () => {
	await storeSession({ cwd, agentDir, provider: "tui-fixture", name: "上次对话" });
	await start();
	await click("上次对话");
	await shown("历史回复");
	terminal.type("/copy\r");
	await expect.poll(() => terminal.writes).toContain(`\x1b]52;c;${Buffer.from("历史回复").toString("base64")}\x07`);
	terminal.type("!pwd");
	paste();
	await shown("[图片 1]");
	await click("新建会话");
	await shown("未命名会话");
	terminal.input("\x1f");
	terminal.type("新草稿");
	await shown("新草稿");
	expect(screen().join("\n")).not.toMatch(/!pwd|历史回复|\[图片 1\]/);
	await click("上次对话");
	await shown("[图片 1]");
	expect(screen().join("\n")).toContain("!pwd");
	terminal.input("\r");
	await shown("命令不支持附件");
	terminal.input("\x1b");
	await shown("!pwd");
	expect(screen().join("\n")).toContain("[图片 1]");
});
