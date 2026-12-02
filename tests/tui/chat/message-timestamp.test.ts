import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import { AssistantMessageComponent, initTheme, parseSkillBlock, SkillInvocationMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { beforeAll, expect, it } from "vitest";
import { configureMessageTimestampRenderer, recordUserMessageTimestamp, resetUserMessageTimestamps } from "../../../src/tui/chat/message-timestamp.ts";

const timestamp = new Date(2026, 6, 31, 9, 5, 7).getTime();
const label = "[2026-07-31 09:05:07]";
const skill = '<skill name="review" location="/skill/SKILL.md">\ncontent\n</skill>';

beforeAll(() => {
	initTheme("dark", false);
	const plain = (text: string) => text;
	configureMessageTimestampRenderer({ dim: plain, userBackground: plain, customBackground: plain });
});

it("回放与重建时，普通消息和技能卡片各自保留原始时间", () => {
	const user: UserMessage = { role: "user", content: "hello", timestamp };
	resetUserMessageTimestamps([user, { ...user, content: skill, timestamp: timestamp + 1000 }]);
	const block = parseSkillBlock(skill);
	if (!block) throw new Error("Invalid skill message");
	for (let i = 0; i < 2; i++) {
		expect(new UserMessageComponent("hello").render(40).join("")).toContain(label);
		expect(new SkillInvocationMessageComponent(block).render(40).join("")).toContain("[2026-07-31 09:05:08]");
	}
});

it("实时消息在窄终端不挤掉正文，拉宽后按组件边距显示事件时间", () => {
	resetUserMessageTimestamps([]);
	recordUserMessageTimestamp({ role: "user", content: "hello", timestamp });
	const component = new UserMessageComponent("hello");
	component.setOutputPad(2);
	const narrow = component.render(12).map(stripTerminalSequences);
	expect(narrow.join("")).toContain("hello");
	expect(narrow.join("")).not.toContain(label);
	expect(component.render(40).map(stripTerminalSequences)).toContain(`${" ".repeat(40 - label.length - 2)}${label}  `);
});

it("回答从思考进入正文时显示时间，完成后追加末个正文块速度和当前思考模式的 TTFT", () => {
	const message: AssistantMessage = {
		role: "assistant", api: "openai-responses", provider: "openai", model: "gpt-test",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		timestamp, stopReason: "pending", content: [{ type: "thinking", thinking: "reasoning" }],
	};
	const component = new AssistantMessageComponent();
	component.updateContent(message, true);
	expect(component.render(80).join("")).not.toContain(label);
	const answer = { ...message, content: [...message.content, { type: "text" as const, text: "answer" }] };
	component.updateContent(answer, true);
	const streaming = component.render(80).join("");
	expect(streaming).toContain(label);
	expect(streaming).not.toContain("[TPS:");
	const completed = { ...answer, stopReason: "stop" as const, content: [...answer.content, { type: "text" as const, text: "second body" }],
		opiPerformance: { bodyTps: { 1: 10, 2: 20 }, ttftWithThinkingMs: 100, ttftWithoutThinkingMs: 500 } };
	component.updateContent(completed, false);
	for (const [hide, ttft] of [[false, "100ms"], [true, "500ms"]] as const) {
		component.setHideThinkingBlock(hide);
		const lines = component.render(80).map(stripTerminalSequences);
		expect(lines.filter(line => line.includes(label)).map(line => line.trim())).toEqual([`[TPS: 20.0, TTFT: ${ttft}]${label}`]);
	}
	const narrow = component.render(40);
	expect(narrow.join("")).toContain(label);
	expect(narrow.join("")).not.toContain("[TPS:");
	expect(narrow.every(line => visibleWidth(line) <= 40)).toBe(true);
});
