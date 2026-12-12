import { expect, it } from "vitest";
import { providerConfig } from "../fixtures.ts";
import { saveModelService, startModelSession } from "../session-fixture.ts";
import { useModelServicesTestSetup } from "../test-support.ts";

const temp = useModelServicesTestSetup();

it("切回模型和回到旧分支时恢复各自的思考等级，重载后遵循新的模型能力", async () => {
	const runtime = await startModelSession(temp.path, providerConfig({ models: [
		{ id: "m", reasoning: true },
		{ id: "other", reasoning: true, defaultThinkingLevel: "low" },
	] }));
	const { session } = runtime;
	try {
		const original = session.model;
		const other = runtime.services.modelRuntime.getModel("gateway", "other");
		if (!original || !other) throw new Error("缺少测试模型");
		session.setThinkingLevel("high");
		const question = session.sessionManager.appendMessage({ role: "user", content: "旧分支问题", timestamp: 1 });
		await session.setModel(other);
		expect(session.thinkingLevel).toBe("low");
		session.setThinkingLevel("medium");
		await session.setModel(original);
		expect(session.thinkingLevel).toBe("high");
		session.setThinkingLevel("low");
		await session.setModel(other);
		expect(session.thinkingLevel).toBe("medium");
		await session.setModel(original);
		await session.recovery.navigateTree(question.id, { summarize: false });
		expect(session.thinkingLevel).toBe("high");

		await saveModelService(temp.path, providerConfig({ models: [{ id: "m", reasoning: false }] }));
		await runtime.reload();
		expect(session.thinkingLevel).toBe("off");
	} finally { await runtime.dispose(); }
});
