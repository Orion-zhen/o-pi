import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { childResult, probeChild } from "../helpers/child-process.ts";
import { useTempDir } from "../helpers/lifecycle.ts";

const temp = useTempDir("opi-web-child-");

it("Web 入口以私有通道执行子任务并回传审批、进度及用量", async () => {
	const binary = process.env.OPI_GUI_TEST_BINARY;
	const result = await probeChild(binary ?? "bun", binary ? [] : [path.resolve("src/web/main.ts")], temp.path,
		{ ...process.env, HOME: temp.path, USERPROFILE: temp.path });
	expect(result).toMatchObject(childResult);
	await expect(readFile(path.join(temp.path, "blocked.txt"))).rejects.toMatchObject({ code: "ENOENT" });
}, 25000);
