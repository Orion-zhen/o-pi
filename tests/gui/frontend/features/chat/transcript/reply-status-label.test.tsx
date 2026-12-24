import { expect, it, vi } from "vitest";
import { Transcript } from "@/features/chat/transcript/transcript.tsx";
import { assistant, source, text, thinking, user } from "../../../../../helpers/transcript-fixtures.ts";
import { clickButton, useChatFixture } from "../../../../helpers/render.ts";

const render = useChatFixture();

it("思考结束后停止观察过程标签，展开历史时不再观察", async () => {
	const observed = new Set<Element>();
	vi.stubGlobal("IntersectionObserver", class {
		observe(element: Element) { if (element.matches(".reply-content .reply-status-label")) observed.add(element); }
		unobserve(element: Element) { observed.delete(element); }
	});
	await render(<Transcript source={source({ messages: [user], streaming: true, streamingMessage: assistant([thinking], "pending") })} />);
	expect([...observed].map(element => element.textContent)).toContain("思考中");
	await render(<Transcript source={source({ messages: [user, assistant([thinking, text("检查完成")], "stop")] })} />);
	expect(observed.size).toBe(0);
	await clickButton(".reply-activity > button");
	expect(document.querySelector(".activity-thinking > button")?.textContent).toBe("思考");
	expect(observed.size).toBe(0);
});
