import { expect, it } from "vitest";
import { providerConfig, saveModelService } from "../fixtures.ts";
import { startModelSession } from "../session-fixture.ts";
import { useModelServicesTestSetup } from "../test-support.ts";

const temp = useModelServicesTestSetup();

it("首次切换应用模型默认值和覆盖，切回模型或旧分支恢复选择，重载后遵循新能力", async () => {
	const runtime = await startModelSession(temp.path, providerConfig({
		models: [
			{ id: "m", reasoning: true },
			{ id: "other", reasoning: true, defaultThinkingLevel: "low" },
			{ id: "overridden", reasoning: true, defaultThinkingLevel: "low" },
		],
		modelOverrides: { overridden: { defaultThinkingLevel: "minimal" } },
	}));
	const { session } = runtime;
	try {
		const original = session.model;
		const other = session.modelRuntime.getModel("gateway", "other");
		const overridden = session.modelRuntime.getModel("gateway", "overridden");
		if (!original || !other || !overridden) throw new Error("缺少测试模型");
		expect(session.thinkingLevel).toBe("off");
		await session.setModel(overridden);
		expect(session.thinkingLevel).toBe("minimal");
		await session.setModel(original);
		expect(session.thinkingLevel).toBe("off");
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
