import { registerExtension } from "../../helpers/extension.ts";
import { describe, expect, it } from "vitest";
import { localSession } from "../../../src/harness/extensions/session.ts";
import { createSubagentExtension } from "../../../src/harness/extensions/subagent.ts";
import { preserveEnv } from "../../helpers/lifecycle.ts";

preserveEnv("PI_SUBAGENT_CHILD", "PI_SUBAGENT_FORK");

describe("subagent recursion", () => {
	it("子进程保留 schema 但运行时阻止递归", async () => {
		process.env.PI_SUBAGENT_CHILD = "1";

		const { registered: [tool] } = registerExtension(createSubagentExtension(localSession()));
		await expect(tool?.execute("call", { tasks: [{ agent: "scout", task: "nested" }] }, undefined, undefined, {}))
			.rejects.toThrow("Recursive subagent calls are forbidden");
	});
});
