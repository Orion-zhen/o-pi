import { expect, it } from "vitest";
import type { SkillLoadDetails } from "../../../../src/harness/skill-context/types.ts";
import { cardText, toolCard } from "../tool-card.ts";

it("技能加载结束后只显示一张结果卡，展开可查看资源位置", () => {
	const card = toolCard("skill", { name: "demo" });
	expect(cardText(card)).toContain("loading");
	const details: SkillLoadDetails = {
		name: "demo", root: "skill://demo", contentHash: "hash", scope: "project", loadedBy: "agent", deduplicated: false, chars: 42,
	};
	card.updateResult({ content: [{ type: "text", text: "skill instructions" }], details, isError: false });
	const collapsed = cardText(card);
	expect(collapsed.match(/\bdemo\b/g)).toHaveLength(1);
	for (const text of ["loaded", "project"]) expect(collapsed).toContain(text);
	expect(collapsed).not.toContain("skill instructions");
	card.setExpanded(true);
	expect(cardText(card)).toContain(details.root);
});
