import { expect, it } from "vitest";
import type { WebSearchSuccessDetails } from "../../../../src/harness/web-tools/core/types.ts";
import { cardText, toolCard } from "../tool-card.ts";

const query = "pi search";
const success: WebSearchSuccessDetails = {
	status: "success", query, providers: ["exa_api", "tinyfish"], downloaded_bytes: 2048, duration_ms: 42,
	results: [
		{ rank: 1, provider: "exa_api", title: "Pi docs", url: "https://example.org/pi", snippet: "Getting started" },
		{ rank: 2, provider: "tinyfish", title: "Pi tools", url: "https://example.org/tools" },
	],
	attempts: [
		{ provider: "exa_api", role: "primary", status: "success", duration_ms: 42, result_count: 1 },
		{ provider: "tinyfish", role: "auxiliary", status: "success", duration_ms: 30, result_count: 1 },
	],
};

it("多来源搜索用进度卡接管调用卡，完成后按需展开结果", () => {
	const control = "\u001b]0;untrusted-title\u0007";
	const card = toolCard("websearch", { query: `pi${control}\n search`, limit: 5 });
	expect(cardText(card)).toContain(query);
	expect(card.render(160).join("")).not.toContain("untrusted-title");
	card.setArgsComplete();
	card.markExecutionStarted();
	card.updateResult({ content: [], details: { status: "progress", phase: "requesting" }, isError: false }, true);
	const progress = cardText(card);
	expect(progress).toContain("searching");
	expect(progress.match(/pi search/g)).toHaveLength(1);
	card.updateResult({ content: [], details: success, isError: false });
	const collapsed = cardText(card);
	expect(collapsed.match(/pi search/g)).toHaveLength(1);
	expect(collapsed).toContain("exa_api+tinyfish");
	expect(collapsed).not.toContain("fallback");
	expect(collapsed).not.toContain("Getting started");
	card.setExpanded(true);
	for (const text of ["Pi docs", "Getting started", "https://example.org/tools", "auxiliary"]) expect(cardText(card)).toContain(text);
});

it("主来源超时后显示回退来源，但不暴露尝试记录中的错误正文", () => {
	const details: WebSearchSuccessDetails = { ...success, attempts: [
		{ provider: "tavily", role: "primary", status: "failed", duration_ms: 10, error: { code: "TIMEOUT", message: "private diagnostic" } },
		...success.attempts,
	] };
	const card = toolCard("websearch", { query });
	card.updateResult({ content: [], details, isError: false });
	expect(cardText(card)).toContain("fallback");
	card.setExpanded(true);
	const output = cardText(card);
	for (const text of ["tavily", "TIMEOUT", "exa_api"]) expect(output).toContain(text);
	expect(output).not.toContain("private diagnostic");
});

it("搜索失败时可展开查看来源和错误码", () => {
	const card = toolCard("websearch", { query });
	card.updateResult({ content: [], isError: true, details: {
		status: "failed", query, provider: "exa_mcp", error: { code: "RATE_LIMITED", message: "rate limited" },
	} });
	expect(cardText(card)).toContain("rate limited");
	card.setExpanded(true);
	const output = cardText(card);
	for (const text of ["exa_mcp", "RATE_LIMITED"]) expect(output).toContain(text);
});
