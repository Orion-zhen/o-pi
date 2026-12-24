import { assert, expect, it } from "vitest";
import { reviewContext } from "../../../../src/harness/tools/approval/review/context.ts";
import { bashRequest, commandCwd, usePolicyFixture } from "./policy-fixture.ts";

const { decide, withPathFact, loadOverrides } = usePolicyFixture();

it.skipIf(process.platform === "win32").each([
	['D=$(cat pointer); cd "$D"; echo >work/login.ts', true],
	['D=$(cat pointer); echo >"$D/work/login.ts"', false],
	['D=$(cat pointer); echo >>"${D}"/work/login.ts', false],
] as const)("未知目录不遮住重定向的路径后缀：%s", async (command, mayWriteHere) => {
	const r = await bashRequest(command);
	expect(decide(r).kind).toBe("allow");
	expect(decide(r, withPathFact("/protected/work/login.ts"))).toMatchObject({ kind: "ask", items: [{ unit: { remember: false } }] });
	expect(decide(r, withPathFact("**/work/login.ts")).kind).toBe("deny");
	expect(decide(r, withPathFact("/protected/other/login.ts")).kind).toBe("allow");
	expect(decide(r, withPathFact(`${commandCwd}/work/login.ts`)).kind).toBe(mayWriteHere ? "deny" : "ask");
});

it.skipIf(process.platform === "win32")("目录变量规则和组合不能因未知路径前缀而漏报", async () => {
	const r = await bashRequest('D=$(cat pointer); echo >"$D/work/login.ts"; git push');
	const config = await loadOverrides({ shell: { facts: { output: { path_globs: ["$HOME/login.ts"] } },
		combinations: { publish: { all: ["output", "release"], action: "deny", reason: "protected release" } } } });
	for (const [policy, rule] of [[config, "publish"], [withPathFact("/protected/**"), "protected"]] as const) {
		const decision = decide(r, policy);
		assert(decision.kind === "ask");
		expect(decision.items.map(item => item.reason)).toContainEqual(expect.stringContaining(`Possible match (${rule})`));
	}
	expect(decide(r, withPathFact("**/work/*.ts"))).toMatchObject({ kind: "deny", rule_name: "protected" });
});

it.skipIf(process.platform === "win32")("全未知目标、动态执行和无法跟踪的目录拼接仍需确认", async () => {
	for (const command of ['D=$(cat pointer); echo >"$D"', 'D=$(cat pointer); echo >$D/report',
		'D=$(cat pointer); echo >"$D/../report"', 'D=$(cat pointer); "$D" >report.log']) {
		expect(decide(await bashRequest(command))).toMatchObject({ kind: "ask", items: [{ reason: "确认动态命令" }] });
	}
});

it.skipIf(process.platform === "win32")("有限循环的裸变量拼接按每个目标审批", async () => {
	const r = await bashRequest('set -eu; for f in x x.y .gitignore LICENSE; do echo test >assets/$f; done');
	expect(decide(r).kind).toBe("allow");
	expect(decide(r, withPathFact(`${commandCwd}/assets/.gitignore`)).kind).toBe("deny");
	for (const command of ['IFS=x; for f in x; do echo >assets/$f; done', 'for f in "x y" "*.ts"; do echo >assets/$f; done', 'f=x; echo >assets/$f*.ts']) {
		expect(decide(await bashRequest(command)).kind).toBe("ask");
	}
});

it.skipIf(process.platform === "win32")("已知路径段排除根目录文件，AI 审批保留未知目录", async () => {
	const request = await bashRequest('read dir; echo >"$dir/work/report.log"');
	expect(decide(request, withPathFact("/report.log")).kind).toBe("allow");
	const decision = decide(request, withPathFact("/work/report.log"));
	assert(decision.kind === "ask");
	expect(reviewContext([], "current", { max_turns: 0, max_tool_calls: 0 }, request, decision)).toContain('"target":"&lt;unknown-dir&gt;/work/report.log"');
});

it.skipIf(process.platform === "win32").each([
	'SECONDS=0; echo >run-$SECONDS', 'SECONDS=0; out=$SECONDS; echo >run-$out', 'for SECONDS in 0; do echo >run-$SECONDS; done',
])("赋值不能把 Bash 计时变量变成精确文件名：%s", async command => {
	expect(decide(await bashRequest(command)).kind).toBe("ask");
});

it("静态子 Bash 仅在能证明默认分词时收窄裸 PID", async () => {
	const request = await bashRequest("bash -c 'echo >run-$$.log'");
	expect(decide(request).kind).toBe("allow");
	expect(decide(request, withPathFact(`${commandCwd}/run-314.log`)).kind).toBe("deny");
	for (const command of ["bash -c 'IFS=3; echo >run-$$.log'", "bash -c 'read IFS; echo >run-$$.log'", "bash -lc 'echo >run-$$.log'"]) {
		expect(decide(await bashRequest(command)).kind).toBe("ask");
	}
});

it("PID 在词尾仍是数字展开，转义的美元符号保持字面含义", async () => {
	const r = await bashRequest('echo >build-$$ 2>&1');
	expect(decide(r).kind).toBe("allow");
	expect(decide(r, withPathFact(`${commandCwd}/build-314`)).kind).toBe("deny");
	expect(decide(r, withPathFact(`${commandCwd}/build-name`)).kind).toBe("allow");
	const literal = await bashRequest('echo >build-\\$\\$');
	expect(decide(literal, withPathFact(`${commandCwd}/build-314`)).kind).toBe("allow");
});
