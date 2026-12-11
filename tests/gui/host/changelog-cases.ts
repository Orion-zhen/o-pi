import { readSnapshot } from "./read-snapshot.ts";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { getPackageDir, SettingsManager, VERSION } from "@earendil-works/pi-coding-agent";
import { GuiHost } from "../../../src/gui/host/host.ts";
import type { GuiClient } from "../../../src/gui/host/client.ts";

type Settings = ReturnType<SettingsManager["getGlobalSettings"]>;

export function changelogTests(context: () => { host: GuiClient; cwd: string; agentDir: string }) {
	const settings = async (): Promise<Settings> => JSON.parse(await readFile(path.join(context().agentDir, "settings.json"), "utf8"));
	const configure = async (value: Partial<Settings>) => {
		await writeFile(path.join(context().agentDir, "settings.json"), JSON.stringify({ ...await settings(), ...value }));
	};
	const versions = async () => {
		const text = await readFile(path.join(getPackageDir(), "CHANGELOG.md"), "utf8");
		const [current, previous, older] = [...text.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((match) => match[1]);
		if (!current || !previous || !older) throw new Error("SDK 更新日志缺少版本条目。");
		expect(current).toBe(VERSION);
		return { current, previous, older };
	};

	describe("GUI 启动更新日志", () => {
		it("只启动后端不记录版本，首次打开界面仅建立基线", async () => {
			const { host } = context();
			expect((await settings()).lastChangelogVersion).toBeUndefined();
			expect(await host.query({ query: "startupChangelog" }, null)).toBeNull();
			expect((await settings()).lastChangelogVersion).toBe(VERSION);
			expect(await host.query({ query: "startupChangelog" }, null)).toBeNull();
		});

		it("只返回新增日志，展示后持久化且不污染会话", async () => {
			const { host, cwd } = context();
			const { current, previous, older } = await versions();
			await configure({ lastChangelogVersion: older, collapseChangelog: true, quietStartup: true });
			const entries = readSnapshot(host).entries;
			// 每个版本各有一个相对链接，不依赖发行说明的具体措辞。
			await writeFile(path.join(cwd, "CHANGELOG.md"), [current, previous, older].map(v => `## [${v}]\n\n[guide](docs/${v}.md)`).join("\n\n"));
			vi.stubEnv("PI_PACKAGE_DIR", cwd);
			const result = await host.query({ query: "startupChangelog" }, null).finally(() => vi.unstubAllEnvs());
			expect(result).toMatchObject({ version: current });
			expect(result?.markdown).toContain(`## [${current}]`);
			expect(result?.markdown).toContain(`## [${previous}]`);
			expect(result?.markdown).not.toContain(`## [${older}]`);
			for (const v of [current, previous]) expect(result?.markdown).toContain(`https://github.com/earendil-works/pi/blob/v${v}/packages/coding-agent/docs/${v}.md`);
			expect((await settings()).lastChangelogVersion).toBe(older);
			// 模拟另一个 SDK 使用者修改配置，确认已读写入只合并自己的字段。
			const other = SettingsManager.create(cwd);
			other.setQuietStartup(false);
			await other.flush();
			await host.dispatch({ action: "startupChangelog", shown: true }, null);
			expect(await settings()).toMatchObject({ lastChangelogVersion: current, collapseChangelog: true, quietStartup: false });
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
			await configure({ lastChangelogVersion: (await versions()).previous });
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
			const { previous } = await versions();
			await configure({ lastChangelogVersion: previous });
			expect(await host.query({ query: "startupChangelog" }, null)).not.toBeNull();
			await host.dispatch({ action: "startupChangelog", shown: false }, null);
			expect((await settings()).lastChangelogVersion).toBe(previous);
			const other = host.host.createClient();
			expect(await other.query({ query: "startupChangelog" }, null)).not.toBeNull();
		});

		it("TUI 已记录版本或降级时不展示，也不回退已读版本", async () => {
			const { host, cwd } = context();
			for (const version of [VERSION, "999.0.0"]) {
				const tui = SettingsManager.create(cwd);
				tui.setLastChangelogVersion(version);
				await tui.flush();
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
			await writeFile(file, JSON.stringify({ lastChangelogVersion: (await versions()).previous }));
			expect(await host.query({ query: "startupChangelog" }, null)).not.toBeNull();
		});
	});
}
