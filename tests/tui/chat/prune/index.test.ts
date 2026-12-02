import { initTheme, keyHint, keyText, SessionManager, type EntryRenderer } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { beforeAll, expect, it, vi } from "vitest";
import { theme } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { createPruneExtension } from "../../../../src/harness/extensions/prune.ts";
import { PRUNE_STATE } from "../../../../src/harness/prune/prune.ts";
import { presentation } from "../../../../src/tui/extensions.ts";
import { pruneState, restoreState } from "../../../harness/prune/fixtures.ts";
import { registerExtension } from "../../../helpers/extension.ts";

beforeAll(() => initTheme("dark", false));

it("恢复会话、切换分支和退出时只显示当前分支的最新 prune 摘要", async () => {
	const sessionManager = SessionManager.inMemory();
	const first = sessionManager.appendCustomEntry(PRUNE_STATE, pruneState(["a", "b"]));
	const second = sessionManager.appendCustomEntry(PRUNE_STATE, pruneState(["a", "b", "c"], ["a", "b"]));
	sessionManager.appendCustomEntry(PRUNE_STATE, restoreState(["a", "b"], second));
	const restored = sessionManager.appendCustomEntry(PRUNE_STATE, restoreState([], first));
	const registerEntryRenderer = vi.fn<(type: string, renderer: EntryRenderer) => void>();
	const { handlers } = registerExtension(createPruneExtension(presentation.prune), { registerEntryRenderer });
	const emit = (event: string) => handlers.get(event)?.({}, { mode: "tui", sessionManager });
	await emit("session_start");
	const renderer = registerEntryRenderer.mock.calls.find(([type]) => type === PRUNE_STATE)?.[1];
	if (!renderer) throw new Error("Missing prune entry renderer");
	const cards = sessionManager.getBranch().flatMap(entry => entry.type === "custom"
		? [renderer(entry, { expanded: false, keyHint, keyText }, theme)] : []);
	const visible = () => cards.flatMap(card => card?.render(80).map(stripTerminalSequences) ?? []);
	expect(visible()).toEqual(["prune: restored 2 tool calls; 0 hidden"]);
	sessionManager.branch(second);
	await emit("session_tree");
	expect(visible()).toEqual(["prune: hid 1 tool calls; 3 hidden"]);
	sessionManager.branch(restored);
	await emit("session_tree");
	expect(visible()).toEqual(["prune: restored 2 tool calls; 0 hidden"]);
	await emit("session_shutdown");
	expect(visible()).toEqual([]);
});

it("RPC 会话不加载摘要组件", async () => {
	const load = vi.fn(presentation.prune);
	const { handlers } = registerExtension(createPruneExtension(load));
	await handlers.get("session_start")?.({}, { mode: "rpc" });
	expect(load).not.toHaveBeenCalled();
});
