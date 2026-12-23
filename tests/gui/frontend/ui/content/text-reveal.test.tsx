import { act } from "react";
import { expect, it } from "vitest";
import { StreamingText } from "@/ui/content/markdown.tsx";
import { Transcript } from "@/features/chat/transcript/transcript.tsx";
import { assistant, source, user } from "../../../../helpers/transcript-fixtures.ts";
import { clickButton, useChatFixture } from "../../../helpers/render.ts";

const render = useChatFixture();
const revealing = () => document.querySelector(".text-reveal")?.textContent;

it("页面恢复后首次同步不补播，仅揭示后续追加", async () => {
	const show = (text: string) => render(<StreamingText text={text} active />);
	const background = (hidden: boolean) => act(() => {
		Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
		document.dispatchEvent(new window.Event("visibilitychange"));
	});
	await show("开始");
	await show("开始输出");
	expect(revealing()).toBe("输出");
	await background(true);
	expect(revealing()).toBeUndefined();
	await background(false);
	await show("开始输出后台结果");
	expect(document.body.textContent).toBe("开始输出后台结果");
	expect(revealing()).toBeUndefined();
	await show("开始输出后台结果追加");
	expect(revealing()).toBe("追加");
});

it("收起思考过程后不播放文字动画，再次展开只揭示新内容", async () => {
	const show = (thinking: string) => render(<Transcript source={source({ messages: [user], streaming: true,
		streamingMessage: assistant([{ type: "thinking", thinking }], "pending") })} />);
	const toggle = () => clickButton(".activity-thinking > button");
	await show("开始");
	await toggle();
	await show("开始思考");
	expect(revealing()).toBeUndefined();
	await toggle();
	expect(document.querySelector(".thinking-content")?.textContent).toBe("开始思考");
	expect(revealing()).toBeUndefined();
	await show("开始思考追加");
	expect(revealing()).toBe("追加");
});
