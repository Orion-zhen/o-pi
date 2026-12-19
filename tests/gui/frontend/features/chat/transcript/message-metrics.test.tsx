import { expect, it } from "vitest";
import { Transcript } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript.tsx";
import { assistant, billedReply, call, result, source, user } from "../../../../../helpers/transcript-fixtures.ts";
import { useChatFixture } from "../../../../helpers/render.ts";

const render = useChatFixture();

it("历史工具调用轮次汇总用量和费用，但不将请求耗时换算成正文速度", async () => {
	const first = { ...assistant([call]), durationMs: 1000 };
	const last = { ...billedReply, durationMs: 1000 };
	await render(<Transcript source={source({ messages: [user, first, result, last] })} />);
	const metrics = () => document.querySelector('[aria-label="本轮消息统计"]')?.textContent;
	const total = metrics();
	for (const label of ["输入 121", "输出 41", "缓存读取 80", "缓存写入 10", "估算费用 $0.0330", "速度 —"]) expect(total).toContain(label);
	await render(<Transcript source={source({ messages: [user, last] })} />);
	const billed = metrics();
	expect(billed).toContain("费用 $0.0330");
	expect(billed).not.toContain("估算");
});
