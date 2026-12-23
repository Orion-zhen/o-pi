import { expect, it } from "vitest";
import { Transcript } from "../../../../../../src/gui/frontend/features/chat/transcript/transcript.tsx";
import { assistant, billedReply, call, result, source, user } from "../../../../../helpers/transcript-fixtures.ts";
import { useChatFixture } from "../../../../helpers/render.ts";

const render = useChatFixture();

it("按轮汇总工具调用用量，区分估算和服务商账单，不将请求耗时换算成正文速度", async () => {
	const messages = [user, { ...assistant([call]), durationMs: 1000 }, result, { ...billedReply, durationMs: 1000 },
		{ ...user, content: "继续", timestamp: 300 }, { ...billedReply, timestamp: 400 }];
	await render(<Transcript source={source({ messages })} />);
	const [total, billed] = [...document.querySelectorAll('[aria-label="本轮消息统计"]')].map(node => node.textContent);
	for (const label of ["输入 121", "输出 41", "缓存读取 80", "缓存写入 10", "估算费用 $0.0330", "速度 —"]) expect(total).toContain(label);
	expect(billed).toContain("输入 120");
	expect(billed).toContain("费用 $0.0330");
	expect(billed).not.toContain("估算");
});
