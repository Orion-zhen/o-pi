import { registerExtension } from "../../helpers/extension.ts";
import { describe, expect, it } from "vitest";
import { localSession } from "../../../src/harness/extensions/session.ts";
import { createSubagentExtension } from "../../../src/harness/extensions/subagent.ts";
import { preserveEnv } from "../../helpers/lifecycle.ts";

preserveEnv("PI_SUBAGENT_CHILD");

describe("subagent recursion", () => {
	it.each(["general", "preset"])("%s 子进程不注册子代理工具或命令", mode => {
		process.env.PI_SUBAGENT_CHILD = mode;

		const { registered, commands } = registerExtension(createSubagentExtension(localSession()));
		expect(registered).toHaveLength(0);
		expect(commands.size).toBe(0);
	});
});
