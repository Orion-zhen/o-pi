import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { userHistoryPath } from "../../../src/harness/platform/storage/paths.ts";
import { UserHistoryStore } from "../../../src/host/interaction/input-history.ts";
import { useTestHome } from "../../helpers/lifecycle.ts";

const temp = useTestHome();

it("输入历史跨块读取并压缩，跳过损坏的记录，按工作目录去重", async () => {
	const file = userHistoryPath();
	const cwd = path.join(temp.path, "项目");
	const line = (text: string) => JSON.stringify({ timestamp: "2026-01-01", session: "s", cwd, text });
	const long = "多行内容\n".repeat(12_000) + "结尾";
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, [
		line("保留"), line("重复"), "{", ...Array.from({ length: 64 }, () => line(long)), line("重复"), "",
	].join("\n"));
	const store = new UserHistoryStore();
	expect(await store.load(cwd)).toEqual(["保留", long, "重复"]);
	await store.append({ cwd: temp.path, session: "other", text: "重复" });
	expect((await stat(file)).size).toBeLessThan(6 * 1024 * 1024);
	expect(await store.load(cwd)).toEqual(["保留", long, "重复"]);
	expect(await store.load(temp.path)).toEqual(["重复"]);
});
