import { readSnapshot } from "./read-snapshot.ts";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import manifest from "../../../package.json" with { type: "json" };
import { newChangelogEntries } from "../../../src/gui/host/changelog.ts";
import type { SessionConfigData } from "../../../src/harness/runtime/settings-file.ts";
import { GuiHost } from "../../../src/gui/host/host.ts";
import type { GuiClient } from "../../../src/gui/host/client.ts";

const VERSION = manifest.version;
const previous = "1.9.1";
type Settings = SessionConfigData & { quietStartup?: boolean; collapseChangelog?: boolean };

export function changelogTests(context: () => { host: GuiClient; cwd: string; agentDir: string }) {
	const settings = async (): Promise<Settings> => JSON.parse(await readFile(path.join(context().agentDir, "settings.json"), "utf8"));
	const configure = async (value: Partial<Settings>) => {
		await writeFile(path.join(context().agentDir, "settings.json"), JSON.stringify({ ...await settings(), ...value }));
	};

	describe("GUI 启动更新日志", () => {
		it("按数字版本筛选跨版本更新，只改写仓库文档链接", () => {
			const entries = ["999.0.0", "1.8.11", "1.8.10", "1.8.9"].map(v => `## [${v}]\n\n[guide](docs/${v}.md) [site](https://example.com)`);
			const markdown = newChangelogEntries(entries.join("\n\n"), "1.8.9");
			expect(markdown).toBe(["1.8.11", "1.8.10"].map(v =>
				`## [${v}]\n\n[guide](https://github.com/Orion-zhen/o-pi/blob/HEAD/docs/${v}.md) [site](https://example.com)`).join("\n\n"));
		});

		it("离线不查询版本，多个连接共用一次 opi 版本检查", async () => {
			const { host } = context();
			const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ version: "99.0.0" }));
			const online = new GuiHost();
			try {
				expect(await host.query({ query: "availableVersion" }, null)).toBeNull();
				expect(request).not.toHaveBeenCalled();
				vi.stubEnv("PI_OFFLINE", undefined);
				vi.stubEnv("PI_SKIP_VERSION_CHECK", undefined);
				for (const client of [online.createClient(), online.createClient()]) {
					expect(await client.query({ query: "availableVersion" }, null)).toBe("99.0.0");
				}
				expect(request).toHaveBeenCalledExactlyOnceWith("https://raw.githubusercontent.com/Orion-zhen/o-pi/HEAD/package.json", expect.anything());
			} finally {
				request.mockRestore();
				vi.unstubAllEnvs();
				await online.dispose();
			}
		});

		it("只启动后端不记录版本，首次打开界面仅建立基线", async () => {
			const { host } = context();
			expect((await settings()).lastChangelogVersion).toBeUndefined();
			expect(await host.query({ query: "startupChangelog" }, null)).toBeNull();
			expect((await settings()).lastChangelogVersion).toBe(VERSION);
			expect(await host.query({ query: "startupChangelog" }, null)).toBeNull();
		});

		it("只返回新增日志，展示后持久化且不污染会话", async () => {
			const { host, cwd } = context();
			await configure({ lastChangelogVersion: previous, collapseChangelog: true, quietStartup: true });
			const entries = readSnapshot(host).entries;
			const result = await host.query({ query: "startupChangelog" }, null);
			expect(result?.version).toBe(VERSION);
			expect(result?.markdown).toContain(`## [${VERSION}]`);
			expect(result?.markdown).not.toContain(`## [${previous}]`);
			expect((await settings()).lastChangelogVersion).toBe(previous);
			// 另一个客户端修改配置时，已读写入只合并自己的字段。
			await configure({ quietStartup: false });
			await host.dispatch({ action: "startupChangelog", shown: true }, null);
			expect(await settings()).toMatchObject({ lastChangelogVersion: VERSION, collapseChangelog: true, quietStartup: false });
			expect(readSnapshot(host).entries).toEqual(entries);
			expect(await host.query({ query: "startupChangelog" }, null)).toBeNull();
			const restarted = new GuiHost();
			try {
				await restarted.start(cwd);
				expect(await restarted.createClient().query({ query: "startupChangelog" }, null)).toBeNull();
			} finally { await restarted.dispose(); }
		});

		it("多个连接只由一个展示，未展示就断开不会消耗日志", async () => {
			const { host } = context();
			await configure({ lastChangelogVersion: previous });
			const other = host.host.createClient();
			const results = await Promise.all([host.query({ query: "startupChangelog" }, null), other.query({ query: "startupChangelog" }, null)]);
			expect(results.filter(Boolean)).toHaveLength(1);
			host.close();
			const notice = await other.query({ query: "startupChangelog" }, null);
			expect(notice?.version).toBe(VERSION);
			await other.dispatch({ action: "startupChangelog", shown: true }, null);
			expect(await other.query({ query: "startupChangelog" }, null)).toBeNull();
		});

		it("查询后切换会话可以归还尚未展示的日志", async () => {
			const { host } = context();
			await configure({ lastChangelogVersion: previous });
			expect(await host.query({ query: "startupChangelog" }, null)).not.toBeNull();
			await host.dispatch({ action: "startupChangelog", shown: false }, null);
			expect((await settings()).lastChangelogVersion).toBe(previous);
			const other = host.host.createClient();
			expect(await other.query({ query: "startupChangelog" }, null)).not.toBeNull();
		});

		it("已记录当前版本或降级时不展示，也不回退已读版本", async () => {
			const { host } = context();
			for (const version of [VERSION, "999.0.0"]) {
				await configure({ lastChangelogVersion: version });
				expect(await host.query({ query: "startupChangelog" }, null)).toBeNull();
				expect((await settings()).lastChangelogVersion).toBe(version);
			}
		});

		it("非法配置不被首次启动覆盖，修复后可正常读取", async () => {
			const { host, agentDir } = context();
			const file = path.join(agentDir, "settings.json");
			await writeFile(file, "{broken");
			await expect(host.query({ query: "startupChangelog" }, null)).rejects.toThrow();
			expect(await readFile(file, "utf8")).toBe("{broken");
			await writeFile(file, JSON.stringify({ lastChangelogVersion: previous }));
			expect(await host.query({ query: "startupChangelog" }, null)).not.toBeNull();
		});
	});
}
