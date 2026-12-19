import { act, type ComponentProps } from "react";
import { expect, it, vi } from "vitest";
import { button, click, named } from "../../forms/form-fixture.ts";
import { expectSaveEnabled, expectSourceBlocked, input, renderSettings, source } from "../../forms/settings-fixture.tsx";
import { AgentSettings } from "../../../../../src/gui/frontend/features/sessions/settings.tsx";
import { sessionSnapshot } from "../../../../helpers/snapshot-fixture.ts";
import sessionSchema from "../../../../../agent/schemas/session.schema.json" with { type: "json" };

const settings: ReturnType<typeof sessionSnapshot>["settings"] = {
	...sessionSnapshot().settings, steering_mode: "one-at-a-time", follow_up_mode: "one-at-a-time",
};
type AgentSend = ComponentProps<typeof AgentSettings>["send"];
const toggle = () => button("自动缩放图片");

async function renderAgent(original?: string | null) {
	const send = vi.fn<AgentSend>().mockResolvedValue(undefined);
	const query = vi.fn().mockResolvedValue(original);
	const rerender = (current = settings) => renderSettings(
		<AgentSettings snapshot={{ settings: current, models: [], model: null }} send={send} query={query} disabled={false} />,
	);
	await rerender();
	return { send, query, rerender };
}

it("表单草稿阻止打开源码，改回原值取消修改，保存使用会话设置操作", async () => {
	const { send, query } = await renderAgent();
	await click(toggle());
	expect(named("session.jsonc")?.disabled).toBe(true);
	await click(toggle());
	expectSaveEnabled(false);
	expect(named("session.jsonc")?.disabled).toBe(false);
	await click(toggle());
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "settings", changes: { "images.auto_resize": false } });
	expect(query).not.toHaveBeenCalled();
});

it("消息队列和缓存保温显示 schema 标题，修改、放弃和保存沿用表单草稿", async () => {
	const { send, query } = await renderAgent();
	const { steering_mode, follow_up_mode, cache_warming } = sessionSchema.properties;
	const choices = (title: string) => [...document.querySelectorAll<HTMLButtonElement>(`[role="radiogroup"][aria-label="${title}"] [role="radio"]`)];
	for (const { title } of [steering_mode, follow_up_mode]) {
		expect(choices(title).map((choice) => choice.closest("label")?.textContent)).toEqual(["逐条发送", "一次发送全部"]);
	}
	const cache = () => choices(cache_warming.title);
	expect(cache().map((choice) => choice.closest("label")?.textContent)).toEqual(cache_warming.oneOf.map(({ title }) => title));
	const choice = cache().find((choice) => choice.closest("label")?.textContent === "关闭");
	await click(choice);
	expect(named("session.jsonc")?.disabled).toBe(true);
	await click("放弃");
	expect(cache().find((choice) => choice.closest("label")?.textContent === "空闲时继续")?.getAttribute("aria-checked")).toBe("true");
	await click(choice);
	await click(choices(steering_mode.title).find((choice) => choice.closest("label")?.textContent === "一次发送全部"));
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "settings", changes: { steering_mode: "all", cache_warming: "off" } });
	expect(query).not.toHaveBeenCalled();
});

it("表单改回原值后跟随最新会话设置，不留下旧草稿", async () => {
	const { rerender } = await renderAgent();
	await click(toggle());
	await click(toggle());
	await rerender({ ...settings, images: { ...settings.images, auto_resize: false } });
	expect(toggle()?.getAttribute("aria-checked")).toBe("false");
	expectSaveEnabled(false);
});

it("无修改的源码退出后重新读取文件，不复用旧缓存", async () => {
	const { query } = await renderAgent();
	query.mockResolvedValueOnce("{}\n").mockResolvedValueOnce('{"images":{"auto_resize":false}}\n');
	await click("session.jsonc");
	expect(source().defaultValue).toBe("{}\n");
	await click("表单");
	await click("session.jsonc");
	expect(query).toHaveBeenCalledTimes(2);
	expect(source().defaultValue).toBe('{"images":{"auto_resize":false}}\n');
	expectSaveEnabled(false);
});

it.each([null, ""])("会话源码为 %j 时初始无修改，保存保留读取版本", async (original) => {
	const { send } = await renderAgent(original);
	await click("session.jsonc");
	expect(source().defaultValue).toBe("");
	expectSaveEnabled(false);
	await input("{}");
	await click("保存");
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveSettingsFile", original, content: "{}" });
});

it("源码跨视图保留草稿，失败不清空，保存和放弃使用精确文本基准", async () => {
	const original = "{}\n";
	const content = '\n{ "images": { "auto_resize": false } }\n';
	const { send, query } = await renderAgent(original);
	send.mockRejectedValueOnce(new Error("保存失败"));
	await click("session.jsonc");
	await input(content);
	await click("表单");
	expect(toggle()?.disabled).toBe(true);
	expectSaveEnabled(true);
	await click("session.jsonc");
	expect(query).toHaveBeenCalledTimes(1);
	expect(source().defaultValue).toBe(content);
	await click("保存");
	expect(source().defaultValue).toBe(content);
	expectSaveEnabled(true);
	await click("保存");
	expect(send).toHaveBeenLastCalledWith({ action: "saveSettingsFile", original, content });
	expectSaveEnabled(false);
	await input(original);
	await click("放弃");
	expect(source().defaultValue).toBe(content);
	expectSaveEnabled(false);
	await input(`\n${content}`);
	await click("保存");
	expect(send).toHaveBeenLastCalledWith({ action: "saveSettingsFile", original: content, content: `\n${content}` });
});

it("源码语法错误阻止保存和返回表单，放弃恢复原文", async () => {
	await renderAgent("{}\n");
	await click("session.jsonc");
	await input('{"images":');
	expectSourceBlocked();
	expect(document.querySelector('[role="alert"]')).not.toBeNull();
	await click("放弃");
	expect(source().defaultValue).toBe("{}\n");
	expect(named("表单")?.disabled).toBe(false);
	expectSaveEnabled(false);
});

it("源码草稿在表单视图放弃后解除表单锁定", async () => {
	await renderAgent("{}");
	await click("session.jsonc");
	await input("\n{}\n");
	await click("表单");
	expect(toggle()?.disabled).toBe(true);
	await click("放弃");
	expect(toggle()?.disabled).toBe(false);
	await click(toggle());
	expectSaveEnabled(true);
});

it("源码读取期间禁用编辑，读取失败后允许重试", async () => {
	const pending = Promise.withResolvers<string>();
	const { query } = await renderAgent("{}");
	query.mockReturnValueOnce(pending.promise);
	await click("session.jsonc");
	expect(toggle()?.disabled).toBe(true);
	expect(named("session.jsonc")?.disabled).toBe(true);
	await act(async () => { pending.reject(new Error("读取失败")); });
	expect(toggle()?.disabled).toBe(false);
	expect(document.querySelector('[role="alert"]')?.textContent).toBe("读取失败");
	await click("session.jsonc");
	expect(source().defaultValue).toBe("{}");
});
