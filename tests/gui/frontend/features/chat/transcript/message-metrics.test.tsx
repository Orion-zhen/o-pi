import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReplyMetrics } from "../../../../../../src/gui/frontend/features/chat/messages/message-meta.tsx";
import { transcriptReplies } from "../../../../../../src/harness/runtime/presentation/transcript/transcript-replies.ts";
import { assistant, billedReply, call, result, source, user } from "../../../../../helpers/transcript-fixtures.ts";

const first = assistant([call]);

it("历史工具调用轮次汇总用量和费用，但不将请求耗时换算成正文速度", () => {
	const reply = transcriptReplies(source({ messages: [user, { ...first, durationMs: 1000 }, result, { ...billedReply, durationMs: 1000 }] }), new Set())
		.find((row) => row.kind === "reply");
	expect(reply?.metrics).toEqual({ input: 121, output: 41, cacheRead: 80, cacheWrite: 10, cost: 0.033, costFromProvider: false });
	expect(reply?.lastAnswer).toMatchObject({ kind: "text", speed: null, metrics: { costFromProvider: true } });
	const answer = reply?.lastAnswer;
	if (!reply || !answer) throw new Error("缺少回复");
	const billed = renderToStaticMarkup(createElement(ReplyMetrics, { ...answer.metrics, speed: null }));
	expect(billed).toContain("费用 $0.0330");
	expect(billed).not.toContain("估算");
	expect(renderToStaticMarkup(createElement(ReplyMetrics, { ...reply.metrics, speed: null }))).toContain("估算费用");
});
