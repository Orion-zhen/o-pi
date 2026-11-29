import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parsePipeline, tokenize } from "../../../src/harness/subagent/commands.ts";
import { exceedsTokenLimit, formatFileHandoff, formatResultForContext } from "../../../src/harness/subagent/output.ts";
import { writeAgentResult } from "../../../src/harness/subagent/persist.ts";
import { countTextTokensSync } from "../../../src/harness/token-counter/count.ts";
import type { UnpersistedSubagentRunResult } from "../../../src/harness/subagent/types.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-subagent-output-");
const workspace = path.resolve("workspace");

describe("subagent commands", () => {
	it("解析引号和管道", () => {
		expect(tokenize(`scout "inspect auth" 'and tests'`)).toEqual(["scout", "inspect auth", "and tests"]);
		expect(parsePipeline(`scout "inspect auth" | reviewer 'inspect tests'`)).toEqual({
			tasks: [
				{ agent: "scout", task: "inspect auth" },
				{ agent: "reviewer", task: "inspect tests" },
			],
		});
	});

	it("语法错误明确", () => {
		expect(parsePipeline(`scout`)).toEqual({ error: "Invalid segment: scout" });
		expect(() => tokenize(`"unterminated`)).toThrow();
	});
});

describe("subagent output", () => {
	it("自动 inline 短输出，超限时只给一行文件路径", () => {
		const outputFile = path.join(workspace, ".pi", "subagents", "runs", "run-1", "scout-1.md");
		const result = { ...runResult(), output: "secret full output", outputFile };
		const outputTokens = countTextTokensSync(result.output).tokens;

		expect(formatResultForContext(result, outputTokens)).toBe(result.output);
		const contextText = formatResultForContext(result, outputTokens - 1);
		expect(contextText).not.toContain("\n");
		expect(contextText).not.toContain("secret full output");
		expect(exceedsTokenLimit(result.output, outputTokens)).toBe(false);
		expect(exceedsTokenLimit(result.output, outputTokens - 1)).toBe(true);

		const handoffText = formatFileHandoff(result);
		expect(handoffText).toContain(outputFile);
		expect(handoffText).not.toContain("\n");
		expect(handoffText).not.toContain("secret full output");
	});

	it("带冒号的 Agent 名称仍能在项目 .pi 下保存运行结果", async () => {
		const result = { ...runResult(), cwd: temp.path, agent: "scout:review" };
		await mkdir(path.join(result.cwd, ".pi"));
		const file = path.join(result.cwd, ".pi", "subagents", "runs", result.runId, "scout_review-1");

		expect(await writeAgentResult(result, 0)).toBe(`${file}.md`);
		await expect(readFile(`${file}.md`, "utf8")).resolves.toBe(result.output);
		expect(JSON.parse(await readFile(`${file}.json`, "utf8"))).toMatchObject({ agent: result.agent, outputFile: `${file}.md` });
	});
});

function runResult(): UnpersistedSubagentRunResult {
	return {
		runId: "run-1",
		mode: "parallel",
		contextMode: "isolated",
		agent: "scout",
		source: "user",
		task: "inspect",
		cwd: workspace,
		tools: ["read"],
		attempts: 1,
		status: "completed",
		exitCode: 0,
		output: "done",
		durationMs: 10,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, contextTokens: 0, turns: 0 },
		events: [],
	};
}
