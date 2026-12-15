import { expect, it } from "vitest";
import { assistant, billedReply, call, replies, result, source, user } from "../../helpers/transcript-fixtures.ts";
import { modelFixture } from "../../helpers/snapshot-fixture.ts";

const first = assistant([call]);

it("每轮独立统计，已移除模型仍显示消息记录中的模型标识", () => {
	const rows = replies(source({ messages: [user, first, result, billedReply,
		{ ...user, timestamp: 300 }, { ...first, timestamp: 400 }],
		models: [modelFixture({ name: "Test Model", contextWindow: 1000 })],
	}));
	expect(rows.map((row) => row.metrics.input)).toEqual([121, 1]);
	expect(rows[0]?.lastAssistant).toEqual({ index: 3, model: "Test Model", timestamp: 200 });
	const history = replies(source({ messages: [user, { ...billedReply, responseModel: "concrete-model" }] }));
	expect(history[0]).toMatchObject({ lastAssistant: { index: 1, model: "test → concrete-model", timestamp: 200 },
		metrics: { costFromProvider: true } });
});
