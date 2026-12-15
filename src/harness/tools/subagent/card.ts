import { arr, compile, lit, num, obj, opt, str, union, type Static } from "@earendil-works/pi-schema";

// 历史记录只校验卡片读取的字段，不将外部数据断言为执行器结果。
const identity = { runId: str(), agent: str(), task: str(), warnings: arr(str()) };
const activity = { durationMs: num(), currentTool: opt(str()), model: opt(str()), thinkingLevel: opt(str()) };
const card = union([
	obj({ ...identity, status: lit("pending") }, { open: true }),
	obj({ ...identity, status: lit("paused"), sessionFile: opt(str()), model: opt(str()), thinkingLevel: opt(str()), output: opt(str()) }, { open: true }),
	obj({ ...identity, ...activity, status: lit("running"), sessionFile: str() }, { open: true }),
	obj({ ...identity, ...activity, status: lit("completed"), sessionFile: opt(str()), output: str(), exitCode: num(),
		stderr: opt(str()), error: opt(str()), stopReason: opt(str()) }, { open: true }),
]);
export type SubagentCard = Static<typeof card>;
export const isSubagentCard = compile(card).check;
