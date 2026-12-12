import { expect, it } from "vitest";
import { cardText, toolCard } from "../tool-card.ts";

it("长命令折叠时只显示末尾，展开后保留完整命令和原生执行结果", () => {
	const command = Array.from({ length: 8 }, (_, i) => `echo line ${i + 1}`).join("\n");
	const card = toolCard("bash", { command });
	const collapsed = cardText(card);
	expect(collapsed).toContain("echo line 8");
	expect(collapsed).not.toContain("echo line 1");
	card.setArgsComplete();
	card.markExecutionStarted();
	const result = { content: [{ type: "text" as const, text: "line 1" }], isError: false };
	card.updateResult(result, true);
	try {
		expect(cardText(card)).toContain("Elapsed");
	} finally {
		card.updateResult({ ...result, content: [{ type: "text", text: "line 1\nline 8" }], durationMs: 250 });
	}
	card.setExpanded(true);
	const expanded = cardText(card);
	for (const value of ["$ echo line 1", "echo line 8", "Took"]) expect(expanded).toContain(value);
	expect(expanded.split("\n").map(line => line.trim())).toContain("line 8");
});
