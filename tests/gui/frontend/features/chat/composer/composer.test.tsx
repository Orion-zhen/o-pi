import { act, createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Composer } from "../../../../../../src/gui/frontend/features/chat/composer/composer.tsx";
import { QueuedMessages } from "../../../../../../src/gui/frontend/features/chat/composer/queued-messages.tsx";
import { TooltipProvider } from "../../../../../../src/gui/frontend/ui/floating/tooltip.tsx";
import { ImagePreviewProvider } from "@/ui/media/image-preview.tsx";
import { SessionViews } from "../../../../../../src/gui/frontend/features/sessions/session-views.ts";
import { click, requireButton as button } from "../../../forms/form-fixture.ts";
import { useReactFixture } from "../../../../helpers/react-fixture.ts";
import { modelFixture, sessionSnapshot } from "../../../../../helpers/snapshot-fixture.ts";
import type { ClientQueryResults, Query } from "../../../../../../src/protocol/queries.ts";
import type { DesktopDrop } from "../../../../../../src/gui/shared/protocol/desktop.ts";
import type { GuiPreferences } from "../../../../../../src/protocol/config/preferences.ts";

const renderRoot = useReactFixture(() => {
	Reflect.deleteProperty(window, "opi");
	vi.useRealTimers();
});
const query = vi.fn<Query>();
beforeEach(() => {
	vi.stubGlobal("HTMLFormElement", window.HTMLFormElement);
	query.mockReset();
});

async function composer(draft = "", shortcut?: GuiPreferences["send_shortcut"]) {
	const preferences = shortcut && { send_shortcut: shortcut };
	const model = modelFixture();
	const initial = { ...sessionSnapshot(), model, models: [model] };
	const views = new SessionViews();
	const view = views.open({ id: initial.sessionId, path: `${initial.sessionId}.jsonl` });
	views.writeDraft(view.id, draft);
	const send = vi.fn(async () => {});
	const editor = createRef<HTMLTextAreaElement>();
	const render = async (snapshot: ReturnType<typeof sessionSnapshot>) => {
		const current = views.open({ id: snapshot.sessionId, path: `${snapshot.sessionId}.jsonl` });
		const gui = { workspaceMissing: false, views, editor, setPanel() {} };
		await renderRoot(<TooltipProvider><ImagePreviewProvider sessionId={current.id} fallbackFocus={editor}>
			<Composer key={current.id} ref={null} style={{}} gui={gui} contextCount={0}
				session={{ view: current, snapshot, send, query: query as Query }}
				preferences={preferences} referenceVersion={0} onSubmit={() => {}} />
		</ImagePreviewProvider></TooltipProvider>);
		return current;
	};
	await render(initial);
	const write = (value: string) => act(async () => views.writeDraft(view.id, value));
	return { view, views, send, render, initial, write };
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
		const fixture = await composer("草稿");
		if (plan) Object.defineProperty(window, "opi", { configurable: true, value: { prepareDrop: async () => plan } });
		await dropFiles(files);
		expect(document.querySelector('[role="alert"]')).toBeNull();
		return fixture;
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
		const { view, write, send } = await drop([new File(["移除"], "remove.txt"), new File([content], "notes.md")]);
		await click(button("移除附件 remove.txt"));
		await write("");
		const submit = button("发送");
		expect(submit.disabled).toBe(false);
		send.mockRejectedValueOnce(new Error("发送失败"));
		await click(submit);
		expect(send).toHaveBeenCalledExactlyOnceWith({ action: "prompt", text: "", images: [], files: [{ name: "notes.md", text: content }], behavior: "steer" });
		expect(document.querySelector('[role="alert"]')?.textContent).toContain("发送失败");
		expect(button("预览附件 notes.md").disabled).toBe(false);
		await click(button("发送"));
		expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ text: "", files: [{ name: "notes.md", text: content }] }));
		expect(view.draft.files).toEqual([]);
	});
	it("发送期间继续编辑并拖入附件，失败后保留新输入并恢复旧附件", async () => {
		const { view, write, send } = await drop([new File(["旧附件"], "old.txt")]);
		const failure = Promise.withResolvers<void>();
		send.mockReturnValueOnce(failure.promise);
		const submit = button("发送");
		await click(submit);
		expect(view.draft.files).toEqual([]);
		await write("新输入");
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
		const { view, write } = await composer("草稿");
		const first = delayedFile("first.txt", "first");
		const second = delayedFile("second.txt", "second");
		await dropFiles([first.file]);
		await dropFiles([second.file]);
		await write("读取期间编辑");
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

async function press(key: string, modifiers: KeyboardEventInit = {}) {
	const editor = document.querySelector("textarea");
	if (!editor) throw new Error("缺少编辑器");
	// 无浏览器环境下 React 使用旧版输入事件监听器。
	Object.assign(editor, { attachEvent() {}, detachEvent() {} });
	editor.dispatchEvent(new window.Event("focusin", { bubbles: true }));
	const event = new window.Event("keydown", { bubbles: true, cancelable: true });
	Object.assign(event, { key, ...modifiers });
	await act(async () => { editor.dispatchEvent(event); });
	return event.defaultPrevented;
}

describe("消息键盘", () => {
	it.each(["enter", "mod-enter"] as const)("按 %s 配置发送，组合输入和换行不提交", async (shortcut) => {
		const { view, send } = await composer("第一行\n第二行", shortcut);
		expect(await press("Enter", { isComposing: true, ctrlKey: true })).toBe(false);
		expect(await press("Enter", { shiftKey: true })).toBe(false);
		if (shortcut === "mod-enter") expect(await press("Enter")).toBe(false);
		expect(send).not.toHaveBeenCalled();
		expect(await press("Enter", { metaKey: shortcut === "mod-enter" })).toBe(true);
		expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: "prompt", text: "第一行\n第二行" }));
		expect(view.draft.text).toBe("");
	});

	it("IME 确认和换候选不触发发送或文件补全", async () => {
		const { send } = await composer("@文件", "enter");
		expect(await press("Tab", { isComposing: true })).toBe(false);
		expect(await press("Enter", { keyCode: 229 })).toBe(false);
		expect(send).not.toHaveBeenCalled();
		expect(query).not.toHaveBeenCalled();
	});
});

describe("输入补全", () => {
	const tab = () => press("Tab");

	it("选中模板后在输入参数时保留用法提示，切换命令后隐藏", async () => {
		const { view, write, render, initial } = await composer("/review");
		await render({ ...initial, commands: [{ name: "review", description: "审查代码", argumentHint: "<范围> [关注点]" }] });
		const hint = () => document.querySelector(":not([inert]) > .composer-command-hint")?.textContent;
		expect(hint()).toBeUndefined();
		await click(document.querySelector<HTMLButtonElement>(".suggestions button"));
		expect(view.draft.text).toBe("/review ");
		expect(hint()).toBe("/review <范围> [关注点]");
		await write("/review src");
		expect(hint()).toBe("/review <范围> [关注点]");
		await write("/other src");
		expect(hint()).toBeUndefined();
	});

	it("普通草稿留在本地，停止输入后仅补全最后的命令", async () => {
		vi.useFakeTimers();
		const { write } = await composer("普通文本");
		await act(() => vi.advanceTimersByTimeAsync(300));
		expect(query).not.toHaveBeenCalled();
		query.mockResolvedValueOnce([]);
		await write("/l");
		await write("/lsp");
		await act(() => vi.advanceTimersByTimeAsync(250));
		expect(query).toHaveBeenCalledExactlyOnceWith({ query: "complete", text: "/lsp" });
	});

	it("同一前缀等待文件补全时重复按 Tab 只请求一次", async () => {
		const pending = Promise.withResolvers<ClientQueryResults["files"]>();
		query.mockReturnValueOnce(pending.promise);
		await composer("@file");
		await tab();
		await tab();
		expect(query).toHaveBeenCalledExactlyOnceWith({ query: "files", prefix: "file" });
		await act(async () => pending.resolve([{ label: "file.ts", value: "file.ts" }]));
		expect(document.querySelector(".suggestions")?.textContent).toBe("file.ts");
	});

	it("编辑后重新查询相同前缀，旧请求失败不覆盖新候选", async () => {
		const first = Promise.withResolvers<ClientQueryResults["files"]>();
		query.mockReturnValueOnce(first.promise).mockResolvedValueOnce([{ label: "file one.ts", value: "src/file one.ts" }]);
		const { view, write } = await composer("@src/file");
		await tab();
		await write("@src/files");
		await write("@src/file");
		await tab();
		await act(async () => first.reject(new Error("过时的读取失败")));
		const suggestion = document.querySelector<HTMLButtonElement>(".suggestions button");
		expect(suggestion?.textContent).toBe("src/file one.ts");
		expect(document.body.textContent).not.toContain("过时的读取失败");
		await click(suggestion);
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

it("取回纯图片消息不覆盖草稿，相同图片可单独移除再发送", async () => {
	const { view, views, send } = await composer("草稿");
	const queued = { data: "queued", mimeType: "image/png" as const };
	const draft = { ...queued, data: "draft" };
	await act(async () => views.writeDraft(view.id, "", "prepend", [draft]));
	await act(async () => views.writeDraft(view.id, "", "prepend", [queued, queued]));
	await click(button("移除附件 1"));
	await click(button("发送"));
	expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: "草稿", images: [queued, draft] }));
});

it("队列默认按可用空间折叠，用户展开后新增消息不再自动收起", async () => {
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
	const clear = vi.fn();
	const queue = { steering: [{ id: 1, text: "引导消息" }], followUp: [] };
	const render = (compact: boolean, messages: ReturnType<typeof sessionSnapshot>["queue"] = queue) => renderRoot(
		<TooltipProvider><QueuedMessages compact={compact} queue={messages} clear={clear} /></TooltipProvider>,
	);
	await render(false);
	const toggle = document.querySelector<HTMLButtonElement>("button[aria-expanded]");
	expect(toggle?.getAttribute("aria-expanded")).toBe("true");
	await render(true);
	expect(toggle?.getAttribute("aria-expanded")).toBe("false");
	await click(toggle);
	await render(true, { ...queue, followUp: [{ id: 2, text: "跟进消息" }] });
	expect(toggle?.getAttribute("aria-expanded")).toBe("true");
	expect(document.querySelector('[aria-label="待发送消息"]')?.textContent).toContain("跟进消息");
	await click(button("清空队列"));
	expect(clear).toHaveBeenCalledOnce();
});

it("切换跟进方式保留草稿，点击发送和键盘发送共用选择", async () => {
	const { initial, render, send, view, write } = await composer("第一条");
	await render({ ...initial, running: true, streaming: true, canChangeSession: false });
	await click(document.querySelector<HTMLButtonElement>('button[aria-label^="当前：Steering"]'));
	expect(view.draft.text).toBe("第一条");
	await click(button("发送"));
	expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ action: "prompt", text: "第一条", behavior: "followUp" }));
	await write("第二条");
	await press("Enter", { ctrlKey: true });
	expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ action: "prompt", text: "第二条", behavior: "followUp" }));
});

it("首次请求暂停，等待期间即使有草稿也可强制停止", async () => {
	const { view, write, render, initial, send } = await composer();
	const running = { ...initial, streaming: true, running: true, canChangeSession: false };
	await render(running);
	await click(button("暂停"));
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "pause" });
	await write("退回的草稿");
	await render({ ...running, pausing: true, canSubmit: false });
	await click(button("停止"));
	expect(send).toHaveBeenLastCalledWith({ action: "abort" });
	expect(view.draft.text).toBe("退回的草稿");
});

it("暂停后输入新指令，发送新消息而非继续原任务", async () => {
	const { write, render, initial, send } = await composer();
	await render({ ...initial, canResume: true });
	expect(button("继续").disabled).toBe(false);
	await write("改做别的");
	await click(button("发送"));
	expect(send).toHaveBeenCalledWith(expect.objectContaining({ action: "prompt", text: "改做别的" }));
});

it.each(["", "保留这份草稿"])("压缩期间停止优先，结束后保留草稿 %j", async (draft) => {
	const { render, initial, send } = await composer(draft);
	await render({ ...initial, running: true, canChangeSession: false, compacting: { kind: "compaction", retry: null } });
	await click(button("停止压缩"));
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "abort" });
	await render(initial);
	expect(document.querySelector("textarea")?.value).toBe(draft);
	expect(button("发送").disabled).toBe(!draft);
});
