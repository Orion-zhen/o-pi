import { expect, it } from "vitest";
import { SubagentSession } from "../../../src/harness/subagent/execution-lifecycle.ts";

it("任务失败释放并发名额，等待任务按入队顺序接手", async () => {
	const session = new SubagentSession();
	const work = Promise.withResolvers<void>();
	const failed = session.run(1, undefined, () => work.promise);
	const started: string[] = [];
	const waiting = ["review", "summarize"].map(task => session.run(1, undefined, async () => { started.push(task); }));
	work.reject(new Error("workspace closed"));
	await expect(failed).rejects.toThrow("workspace closed");
	await Promise.all(waiting);
	expect(started).toEqual(["review", "summarize"]);
});
