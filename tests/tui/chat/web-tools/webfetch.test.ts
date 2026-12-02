import { expect, it } from "vitest";
import type { WebFetchSuccessDetails } from "../../../../src/harness/web-tools/core/types.ts";
import { cardText, toolCard } from "../tool-card.ts";

it("网页查找从流式调用更新为结果卡：折叠显示命中摘要，展开显示片段", () => {
	const card = toolCard("webfetch", {});
	const url = "https://example.com/page?token=private";
	card.updateArgs({ url, find: "example", offset: 100 });
	card.setArgsComplete();
	card.markExecutionStarted();
	expect(cardText(card)).toContain("example.com/page");
	expect(cardText(card)).not.toContain("private");
	card.updateResult({ content: [], details: { status: "progress", phase: "downloading", received_bytes: 2048 }, isError: false }, true);
	const progress = cardText(card);
	expect(progress).toContain("downloading");
	expect(progress.match(/webfetch/g)).toHaveLength(1);

	const details: WebFetchSuccessDetails = {
		status: "success", scope: "static_response", requested_url: url, final_url: "https://example.com/final",
		page_kind: "article", text_source: "readability", title: "Example article", http_status: 200, format: "markdown",
		completeness: "partial", omissions: [{ kind: "embedded_content", reason: "iframe_not_fetched" }],
		range: { kind: "find", start: 100, total: 3000, matches: 2, passages: [{ start: 110, end: 160 }], has_more: false },
		deferred_fragments: { discovered: 0, resolved: 0, limited: false }, media: { discovered: 0, returned: 0 },
		authenticated: false, redirect_count: 1, snapshot: "created", downloaded_bytes: 4096, total_chars: 3000,
		duration_ms: 42, preview: "[110-160]\nMatching excerpt.",
	};
	card.updateResult({ content: [], details, isError: false });
	const collapsed = cardText(card);
	expect(collapsed).toContain("2 matches, 1 excerpts");
	expect(collapsed.match(/webfetch/g)).toHaveLength(1);
	expect(collapsed).not.toContain("Matching excerpt.");
	card.setExpanded(true);
	const expanded = cardText(card);
	for (const text of [details.title, details.final_url, "iframe_not_fetched", "[110-160]", "Matching excerpt."]) expect(expanded).toContain(text);
});

it("请求被拦截时显示失败原因，展开可见错误码", () => {
	const url = "http://127.0.0.1/";
	const card = toolCard("webfetch", { url });
	card.updateResult({ content: [], isError: true, details: {
		status: "failed", requested_url: url, error: { code: "BLOCKED_ADDRESS", message: "private network address" },
	} });
	expect(cardText(card)).toContain("private network address");
	card.setExpanded(true);
	expect(cardText(card)).toContain("BLOCKED_ADDRESS");
});
