import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { userHistoryPath } from "../../../../src/harness/platform/storage/paths.ts";
import { UserHistoryStore } from "../../../../src/harness/platform/storage/user-history.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-history-");
preserveEnv("HOME", "USERPROFILE");

it("输入历史跨块读取并压缩，跳过坏行和超长行，每个工作目录只保留最新的重复输入", async () => {
	setTestHome(temp.path);
	const file = userHistoryPath();
	const cwd = path.join(temp.path, "项目");
	const line = (text: string) => JSON.stringify({ timestamp: "2026-01-01", session: "s", cwd, text });
	const long = "多行内容\n".repeat(12_000) + "结尾";
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, [line("保留"), line("重复"), line("x".repeat(8 * 1024 * 1024)), "{", line(long), line("重复"), ""].join("\n"));
	const store = new UserHistoryStore();
	const texts = async (directory: string) => (await store.load(directory)).map(item => item.text);
	expect(await texts(cwd)).toEqual(["保留", long, "重复"]);
	await store.append({ cwd: temp.path, session: "other", text: "重复" });
	expect((await stat(file)).size).toBeLessThan(6 * 1024 * 1024);
	expect(await texts(cwd)).toEqual(["保留", long, "重复"]);
	expect(await texts(temp.path)).toEqual(["重复"]);
});
