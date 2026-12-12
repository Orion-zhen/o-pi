import { ProcessTerminal, TuiMainScreen, stripTerminalSequences } from "@earendil-works/pi-tui";
import { beforeEach, expect, it, vi } from "vitest";
import { SessionManager } from "../../../src/harness/session/manager.ts";
import { CONFIG_DEFINITIONS, loadMergedConfig } from "../../../src/harness/config/loader.ts";
import { initTheme } from "../../../src/tui/theme/theme.ts";
import { TuiSession } from "../../../src/tui/shell/session.ts";
import type { TuiConfig } from "../../../src/tui/types.ts";
import { openTestSession } from "../../helpers/session.ts";
import { useTestConfigs, useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-tui-session-");
useTestConfigs();
beforeEach(() => initTheme("dark", false));

it("等待审批时更新远端标题，退出后忽略过期的分支查询", async () => {
	const runtime = await openTestSession(SessionManager.inMemory(temp.path));
	const tui = new TuiMainScreen(new ProcessTerminal());
	const setTitle = vi.spyOn(tui.terminal, "setTitle").mockImplementation(() => {});
	tui.requestRender = () => {};
	const pending = Promise.withResolvers<{ code: number; output: string }>();
	const remote = { target: { protocol: "ssh" as const, path: "/project", authority: "build" },
		worktreeGit: vi.fn(async () => ({ code: 0, output: "main" })).mockReturnValueOnce(pending.promise) };
	const config = await loadMergedConfig<TuiConfig>(CONFIG_DEFINITIONS.tui);
	const shell = new TuiSession(tui, { notify() {} }, runtime, config, remote);
	try {
		const first = shell.refreshBranch();
		await shell.refreshBranch();
		shell.leaveHome();
		shell.refresh("waiting");
		expect(setTitle.mock.lastCall?.[0]).toContain("build:/project · main");
		expect(setTitle.mock.lastCall?.[0]).toContain("waiting");
		expect(shell.footer(120).map(stripTerminalSequences).join("")).toContain("tools");
		await shell.dispose();
		setTitle.mockClear();
		pending.resolve({ code: 0, output: "stale" });
		await first;
		expect(setTitle).not.toHaveBeenCalled();
	} finally { await runtime.dispose(); }
});
