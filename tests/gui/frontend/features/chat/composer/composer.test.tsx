import { act, createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Composer } from "../../../../../../src/gui/frontend/features/chat/composer/composer.tsx";
import { TooltipProvider } from "../../../../../../src/gui/frontend/ui/tooltip.tsx";
import { SessionViews } from "../../../../../../src/gui/frontend/features/sessions/session-views.ts";
import { useReactFixture } from "../../../../helpers/react-fixture.ts";
import { modelFixture, sessionSnapshot } from "../../../../../helpers/snapshot-fixture.ts";
import type { ClientQueryResults, Query } from "../../../../../../src/protocol/queries.ts";
import type { DesktopDrop } from "../../../../../../src/gui/shared/protocol/desktop.ts";

const renderRoot = useReactFixture(() => {
	Reflect.deleteProperty(window, "opi");
	vi.useRealTimers();
});
const query = vi.fn<Query>();
beforeEach(() => {
	vi.stubGlobal("HTMLFormElement", window.HTMLFormElement);
	query.mockReset();
});

async function composer(draft = "", connected = true) {
	const model = modelFixture();
	const initial = { ...sessionSnapshot(), model, models: [model] };
	const views = new SessionViews();
	const view = views.open({ id: initial.sessionId, path: `${initial.sessionId}.jsonl` });
	views.writeDraft(view.id, draft);
	const send = vi.fn(async () => {});
	const editor = createRef<HTMLTextAreaElement>();
	const render = async (snapshot: ReturnType<typeof sessionSnapshot>) => {
		const target = { id: snapshot.sessionId, cwd: snapshot.cwd, path: `${snapshot.sessionId}.jsonl` };
		const current = views.open(target);
		const gui = { connected, canSubmit: connected && snapshot.canSubmit, workspaceMissing: false, views, editor, setPanel() {} };
		await renderRoot(<TooltipProvider><Composer key={target.id} ref={null} style={{}} gui={gui} contextCount={0}
			session={{ state: "ready", target, view: current, snapshot, send, query: query as Query, dialogs: [], notices: [], stats: undefined, telemetry: undefined }}
			preferences={undefined} referenceVersion={0} onSubmit={() => {}} /></TooltipProvider>);
		return current;
	};
	await render(initial);
	return { view, views, send, render, initial };
}

function button(label: string) {
	const element = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
	if (!element) throw new Error(`缺少按钮 ${label}`);
	return element;
}

async function dropFiles(files: File[]) {
	const card = document.querySelector(".composer-card");
	if (!card) throw new Error("缺少拖入区域");
	const event = new window.Event("drop", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "dataTransfer", { value: { files, types: ["Files"] } });
	await act(async () => {
		card.dispatchEvent(event);
		// 首次识别文件签名和非 UTF-8 编码时会按需加载模块。
		await vi.dynamicImportSettled();
	});
	expect(event.defaultPrevented).toBe(true);
}

describe("文件拖入", () => {
	async function drop(files: File[], plan?: DesktopDrop) {
		const { view, views, send } = await composer("草稿");
		if (plan) Object.defineProperty(window, "opi", { configurable: true, value: { prepareDrop: async () => plan } });
		await dropFiles(files);
		expect(document.querySelector('[role="alert"]')).toBeNull();
		return { view, views, send };
	}

	it("混合拖入文件和目录时，文件保留为附件，目录插入引用，不自动发送", async () => {
		const { view, send } = await drop([
			new File(["工作区文件"], "你好 world.txt"), new File(["不应读入"], "folder"), new File(["外部内容"], "outside.txt"),
		], { kind: "insert", attachments: [0, 2], references: ["folder"] });
		expect(view.draft.text).toBe("草稿 @folder ");
		expect(view.draft.files).toMatchObject([{ name: "你好 world.txt", text: "工作区文件" }, { name: "outside.txt", text: "外部内容" }]);
		expect(send).not.toHaveBeenCalled();
	});
	it("取消外部目录操作不修改草稿，也不将目录作为附件读取", async () => {
		const { view, send } = await drop([new File(["目录不应读入"], "outside")], { kind: "cancel" });
		expect(view.draft.text).toBe("草稿");
		expect(send).not.toHaveBeenCalled();
	});
	it("选择打开外部目录时只切换工作区", async () => {
		const { view, send } = await drop([new File([], "outside")], { kind: "workspace", path: "/outside" });
		expect(view.draft.text).toBe("草稿");
		expect(send).toHaveBeenCalledExactlyOnceWith({ action: "workspace", path: "/outside" });
	});
	it("Web 没有桌面桥接时仍按附件处理", async () => {
		const { view, send } = await drop([new File(["文件内容"], "file.txt")]);
		expect(view.draft.text).toBe("草稿");
		expect(view.draft.files).toMatchObject([{ name: "file.txt", text: "文件内容", size: 12 }]);
		expect(document.querySelector('button[aria-label="预览附件 file.txt"]')?.textContent).toContain("12 B");
		expect(document.body.textContent).not.toContain("文件内容");
		expect(send).not.toHaveBeenCalled();
	});
	it("文本附件可移除和单独发送，发送失败后仍以附件恢复", async () => {
		const content = "@missing.txt\n# 标题\n$x$\n<script>内容</script>";
		const { view, views, send } = await drop([new File(["移除"], "remove.txt"), new File([content], "notes.md")]);
		const remove = button("移除附件 remove.txt");
		await act(async () => { remove.click(); views.writeDraft(view.id, ""); });
		expect(view.draft.files).toHaveLength(1);
		const submit = button("发送");
		expect(submit.disabled).toBe(false);
		send.mockRejectedValueOnce(new Error("发送失败"));
		await act(async () => submit.click());
		expect(send).toHaveBeenCalledExactlyOnceWith({ action: "prompt", text: "", images: [], files: [{ name: "notes.md", text: content }], behavior: "steer" });
		expect(view.draft.text).toBe("");
		expect(view.draft.files).toMatchObject([{ name: "notes.md", text: content }]);
		await act(async () => submit.click());
		expect(view.draft.files).toEqual([]);
	});
	it("发送期间继续编辑并拖入附件，失败后保留新输入并恢复旧附件", async () => {
		const { view, views, send } = await drop([new File(["旧附件"], "old.txt")]);
		const failure = Promise.withResolvers<void>();
		send.mockReturnValueOnce(failure.promise);
		const submit = button("发送");
		await act(async () => submit.click());
		expect(view.draft.files).toEqual([]);
		await act(async () => views.writeDraft(view.id, "新输入"));
		await dropFiles([new File(["新附件"], "new.txt")]);
		await act(async () => { failure.reject(new Error("发送失败")); });
		expect(view.draft.text).toBe("新输入");
		expect(view.draft.files).toMatchObject([{ name: "old.txt", text: "旧附件" }, { name: "new.txt", text: "新附件" }]);
	});
});

describe("读取附件", () => {
	function delayedFile(name: string, text: string) {
		const gate = Promise.withResolvers<void>();
		const file = new File([text], name);
		const header = file.slice();
		vi.spyOn(header, "arrayBuffer").mockImplementation(() => gate.promise.then(() => file.arrayBuffer()));
		vi.spyOn(file, "slice").mockReturnValue(header);
		return { file, finish: () => act(async () => gate.resolve()) };
	}

	it("并发读取文件时保留新输入，所有附件处理完才允许发送", async () => {
		const { view, views } = await composer("草稿");
		const first = delayedFile("first.txt", "first");
		const second = delayedFile("second.txt", "second");
		await dropFiles([first.file]);
		await dropFiles([second.file]);
		await act(async () => views.writeDraft(view.id, "读取期间编辑"));
		await second.finish();
		expect(button("发送").disabled).toBe(true);
		await first.finish();
		expect(button("发送").disabled).toBe(false);
		expect(view.draft.text).toBe("读取期间编辑");
		expect(view.draft.files).toMatchObject([{ name: "second.txt", text: "second" }, { name: "first.txt", text: "first" }]);
	});

	it("不支持的二进制附件报错后仍等待另一批文件", async () => {
		const { view } = await composer("草稿");
		const delayed = delayedFile("pending.txt", "成功附件");
		await dropFiles([delayed.file]);
		await dropFiles([new File([new Uint8Array([0])], "binary.bin")]);
		expect(document.querySelector('[role="alert"]')?.textContent).toContain("不支持二进制附件");
		expect(button("发送").disabled).toBe(true);
		await delayed.finish();
		expect(button("发送").disabled).toBe(false);
		expect(view.draft.files).toMatchObject([{ name: "pending.txt", text: "成功附件" }]);
	});

	it("切换会话取消未完成的读取和迟到的桌面拖入", async () => {
		const plan = Promise.withResolvers<DesktopDrop>();
		const insert: DesktopDrop = { kind: "insert", attachments: [0], references: [] };
		const prepareDrop = vi.fn().mockResolvedValueOnce(insert).mockReturnValueOnce(plan.promise);
		Object.defineProperty(window, "opi", { configurable: true, value: { prepareDrop } });
		const { view, render, initial } = await composer();
		const first = delayedFile("first.txt", "不应写入");
		await dropFiles([first.file]);
		await dropFiles([new File(["迟到附件"], "late.txt")]);
		const next = await render({ ...initial, sessionId: "next" });
		await first.finish();
		await act(async () => plan.resolve(insert));
		expect(view.draft.files).toEqual([]);
		expect(next.draft.files).toEqual([]);
		expect(document.querySelector('[role="alert"]')).toBeNull();
	});
});

describe("输入补全", () => {
	async function tab() {
		const editor = document.querySelector("textarea");
		if (!editor) throw new Error("缺少编辑器");
		// 无浏览器环境下 React 使用旧版输入事件监听器。
		Object.assign(editor, { attachEvent() {}, detachEvent() {} });
		editor.dispatchEvent(new window.Event("focusin", { bubbles: true }));
		const event = new window.Event("keydown", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "key", { value: "Tab" });
		await act(async () => { editor.dispatchEvent(event); });
	}

	it("选中模板后在输入参数时保留用法提示，切换命令后隐藏", async () => {
		const { view, views, render, initial } = await composer("/review");
		await render({ ...initial, commands: [{ name: "review", description: "审查代码", argumentHint: "<范围> [关注点]" }] });
		const hint = () => document.querySelector(":not([inert]) > .composer-command-hint")?.textContent;
		expect(hint()).toBeUndefined();
		await act(async () => document.querySelector<HTMLButtonElement>(".suggestions button")?.click());
		expect(view.draft.text).toBe("/review ");
		expect(hint()).toBe("/review <范围> [关注点]");
		await act(async () => views.writeDraft(view.id, "/review src"));
		expect(hint()).toBe("/review <范围> [关注点]");
		await act(async () => views.writeDraft(view.id, "/other src"));
		expect(hint()).toBeUndefined();
	});

	it("普通草稿留在本地，停止输入后仅补全最后的命令", async () => {
		vi.useFakeTimers();
		const { view, views } = await composer("普通文本");
		await act(() => vi.advanceTimersByTimeAsync(300));
		expect(query).not.toHaveBeenCalled();
		query.mockResolvedValueOnce([]);
		await act(async () => views.writeDraft(view.id, "/l"));
		await act(async () => views.writeDraft(view.id, "/lsp"));
		await act(() => vi.advanceTimersByTimeAsync(250));
		expect(query).toHaveBeenCalledExactlyOnceWith({ query: "complete", text: "/lsp" });
	});

	it("断开连接时跳过文件补全", async () => {
		await composer("@file", false);
		await tab();
		expect(query).not.toHaveBeenCalled();
	});

	it("编辑后重新查询相同前缀，旧请求失败不覆盖新候选", async () => {
		const first = Promise.withResolvers<ClientQueryResults["files"]>();
		query.mockReturnValueOnce(first.promise).mockResolvedValueOnce([{ label: "file one.ts", value: "src/file one.ts" }]);
		const { view, views } = await composer("@src/file");
		await tab();
		await act(async () => views.writeDraft(view.id, "@src/files"));
		await act(async () => views.writeDraft(view.id, "@src/file"));
		await tab();
		await act(async () => first.reject(new Error("过时的读取失败")));
		const suggestion = document.querySelector<HTMLButtonElement>(".suggestions button");
		expect(suggestion?.textContent).toBe("src/file one.ts");
		expect(document.body.textContent).not.toContain("过时的读取失败");
		await act(async () => suggestion?.click());
		expect(view.draft.text).toBe('@"src/file one.ts" ');
	});

	it("切换会话后同一前缀不会混入旧会话候选", async () => {
		const first = Promise.withResolvers<ClientQueryResults["files"]>();
		query.mockReturnValueOnce(first.promise).mockResolvedValueOnce([{ label: "file-new.ts", value: "file-new.ts" }]);
		const { render, initial, views } = await composer("@file");
		await tab();
		const next = await render({ ...initial, sessionId: "next" });
		await act(async () => views.writeDraft(next.id, "@file"));
		await tab();
		await act(async () => first.resolve([{ label: "file-old.ts", value: "file-old.ts" }]));
		expect(document.querySelector(".suggestions")?.textContent).toBe("file-new.ts");
	});
});

it("首次请求暂停，等待期间即使有草稿也可强制停止", async () => {
	const { view, views, render, initial, send } = await composer();
	const running = { ...initial, streaming: true, running: true, canChangeSession: false };
	await render(running);
	await act(async () => button("暂停").click());
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "pause" });
	await act(async () => views.writeDraft(view.id, "退回的草稿"));
	await render({ ...running, pausing: true, canSubmit: false });
	await act(async () => button("停止").click());
	expect(send).toHaveBeenLastCalledWith({ action: "abort" });
	expect(view.draft.text).toBe("退回的草稿");
});

it("暂停后输入新指令，发送新消息而非继续原任务", async () => {
	const { view, views, render, initial, send } = await composer();
	await render({ ...initial, canResume: true });
	expect(button("继续").disabled).toBe(false);
	await act(async () => views.writeDraft(view.id, "改做别的"));
	await act(async () => button("发送").click());
	expect(send).toHaveBeenCalledWith(expect.objectContaining({ action: "prompt", text: "改做别的" }));
});

it.each(["", "保留这份草稿"])("压缩期间停止优先，结束后保留草稿 %j", async (draft) => {
	const { render, initial, view, send } = await composer(draft);
	await render({ ...initial, running: true, canChangeSession: false, compacting: { kind: "compaction", retry: null } });
	await act(async () => button("停止压缩").click());
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "abort" });
	await render(initial);
	expect(view.draft.text).toBe(draft);
	expect(document.querySelector("textarea")?.value).toBe(draft);
	expect(button("发送").disabled).toBe(!draft);
	await render({ ...initial, running: true, canChangeSession: false });
	expect(button(draft ? "发送" : "停止").disabled).toBe(false);
});
