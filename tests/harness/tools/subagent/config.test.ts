import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { loadSubagentConfig } from "../../../../src/harness/tools/subagent/config.ts";
import { useTestConfigs } from "../../../helpers/lifecycle.ts";

const configFile = useTestConfigs();

it("使用用户配置的并发上限和任务超时", async () => {
	await writeFile(configFile("subagent"), '{ // local GPU\n "max_concurrency": 2, "timeout_seconds": 120, }');
	expect(await loadSubagentConfig()).toMatchObject({ maxConcurrency: 2, timeoutSeconds: 120 });
});

it("拒绝零并发配置，而不是让委派的任务一直排队", async () => {
	await writeFile(configFile("subagent"), '{"max_concurrency":0}');
	await expect(loadSubagentConfig()).rejects.toThrow("user config does not match schema");
});
