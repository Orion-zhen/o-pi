import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { createGrepTestContext, expectGrepSuccess } from "../../../harness/file-tools/grep-fixtures.ts";
import { grepWorkspaceFiles } from "../../../helpers/grep-tool.ts";
import { cardText, toolCard } from "../tool-card.ts";

const workspace = createGrepTestContext();

it("grep 默认调用显示正则搜索摘要", () => {
	const card = toolCard("grep", { query: "note" });
	expect(cardText(card).split("\n").at(-1)?.trim()).toBe("regex");
});

it("grep 字面搜索保留查询和范围，展开显示代码位置、文本命中和失败的目录", async () => {
	await writeFile(path.join(workspace.workspace, "auth.ts"), "export function login() {\n  return authenticate(user);\n}\n");
	await writeFile(path.join(workspace.workspace, "notes.txt"), "authenticate(user) once\nauthenticate(user) twice\n");
	const args = { query: "authenticate(user)", mode: "literal" as const, path: ["auth.ts", "notes.txt", "missing"] };
	const card = toolCard("grep", args);
	expect(cardText(card)).toContain(args.query);
	const details = expectGrepSuccess(await grepWorkspaceFiles(workspace.workspace, args));
	card.updateResult({ content: [], details, isError: false });
	const collapsed = cardText(card);
	expect(collapsed).toContain("literal");
	expect(collapsed).not.toContain("twice");
	card.setExpanded(true);
	const expanded = cardText(card);
	for (const value of ["symbol=login", "notes.txt:", "1: authenticate(user) once", "2: authenticate(user) twice", "missing:PATH_NOT_FOUND"]) expect(expanded).toContain(value);
	expect(expanded).not.toContain("return authenticate(user)");
});
