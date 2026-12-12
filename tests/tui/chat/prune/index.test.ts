import { initTheme, theme } from "../../../../src/tui/theme/theme.ts";
import { SessionManager } from "../../../../src/harness/session/manager.ts";
import { renderPruneEntry, syncPruneTuiState, resetPruneTuiState } from "../../../../src/tui/chat/prune/index.ts";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { beforeAll, expect, it } from "vitest";
import { PRUNE_STATE } from "../../../../src/harness/prune/prune.ts";
import { pruneState, restoreState } from "../../../harness/prune/fixtures.ts";

beforeAll(() => initTheme("dark", false));

it("恢复会话、切换分支和退出时只显示当前分支的最新 prune 摘要", async () => {
	const sessionManager = SessionManager.inMemory();
	const first = sessionManager.appendCustomEntry(PRUNE_STATE, pruneState(["a", "b"]));
	const second = sessionManager.appendCustomEntry(PRUNE_STATE, pruneState(["a", "b", "c"], ["a", "b"]));
	sessionManager.appendCustomEntry(PRUNE_STATE, restoreState(["a", "b"], second));
	const restored = sessionManager.appendCustomEntry(PRUNE_STATE, restoreState([], first));
	syncPruneTuiState(sessionManager.getBranch());
	const cards = sessionManager.getBranch().flatMap(entry => entry.type === "custom"
		? [renderPruneEntry(entry, theme)] : []);
	const visible = () => cards.flatMap(card => card?.render(80).map(stripTerminalSequences) ?? []);
	expect(visible()).toEqual(["prune: restored 2 tool calls; 0 hidden"]);
	sessionManager.branch(second);
	syncPruneTuiState(sessionManager.getBranch());
	expect(visible()).toEqual(["prune: hid 1 tool calls; 3 hidden"]);
	sessionManager.branch(restored);
	syncPruneTuiState(sessionManager.getBranch());
	expect(visible()).toEqual(["prune: restored 2 tool calls; 0 hidden"]);
	resetPruneTuiState();
	expect(visible()).toEqual([]);
});
