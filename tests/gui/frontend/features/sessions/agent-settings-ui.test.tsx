import { act, type ComponentProps } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { AgentSettings } from "../../../../../src/gui/frontend/features/sessions/settings.tsx";
import type { SourceEditor } from "../../../../../src/gui/frontend/forms/source-editor.tsx";
import { SettingsStateContext, useSettingsCoordinator } from "../../../../../src/gui/frontend/forms/drafts.tsx";
import { SettingsActions } from "../../../../../src/gui/frontend/forms/settings-controls.tsx";
import { TooltipProvider } from "../../../../../src/gui/frontend/ui/tooltip.tsx";
import { sessionSnapshot } from "../../../../helpers/snapshot-fixture.ts";
import { useReactFixture } from "../../../helpers/react-fixture.ts";
import sessionSchema from "../../../../../agent/schemas/session.schema.json" with { type: "json" };

vi.mock("../../../../../src/gui/frontend/forms/source-editor.tsx", () => ({
	SourceEditor: ({ label, value, disabled, onChange }: ComponentProps<typeof SourceEditor>) =>
		<textarea aria-label={label} value={value} disabled={disabled} onInput={(event) => onChange(event.currentTarget.value)} />,
}));
const render = useReactFixture();
beforeEach(() => {
	vi.stubGlobal("HTMLFormElement", window.HTMLFormElement);
	vi.stubGlobal("MutationObserver", window.MutationObserver);
	vi.stubGlobal("getComputedStyle", (element: HTMLElement) => element.style);
});
const settings: ComponentProps<typeof AgentSettings>["settings"] = {
	...sessionSnapshot().settings, steering_mode: "one-at-a-time", follow_up_mode: "one-at-a-time",
};
type AgentSend = ComponentProps<typeof AgentSettings>["send"];
function View({ send, query, current = settings }: Pick<ComponentProps<typeof AgentSettings>, "send" | "query"> & { current?: typeof settings }) {
	const state = useSettingsCoordinator();
	return <TooltipProvider><SettingsStateContext value={state}>
		<output data-dirty={state.dirty} />
		<AgentSettings settings={current} models={[]} currentModel={null} send={send} query={query} disabled={false} />
		<SettingsActions count={state.dirtyPages.size} saving={state.saving} blocked={state.blocked} disabled={false}
			error={state.error} status={state.status} save={state.save} discard={state.discard} />
	</SettingsStateContext></TooltipProvider>;
}
const named = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent === text);
const toggle = () => document.querySelector<HTMLButtonElement>('button[aria-label="自动缩放图片"]');
const source = () => document.querySelector<HTMLTextAreaElement>("textarea");
async function click(element: HTMLButtonElement | null | undefined) {
	expect(element).toBeTruthy();
	await act(async () => element?.click());
}
async function input(content: string) {
	const element = source();
	if (!element) throw new Error("缺少源码编辑器");
	await act(async () => { element.value = content; element.dispatchEvent(new window.Event("input", { bubbles: true })); });
}

it("表单草稿阻止打开源码，改回原值取消修改，保存使用会话设置操作", async () => {
	const send = vi.fn<AgentSend>().mockResolvedValue(undefined);
	const query = vi.fn();
	await render(<View send={send} query={query} />);
	await click(toggle());
	expect(named("session.jsonc")?.disabled).toBe(true);
	await click(toggle());
	expect(named("保存")?.disabled).toBe(true);
	expect(named("session.jsonc")?.disabled).toBe(false);
	await click(toggle());
	await click(named("保存"));
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "settings", changes: { "images.auto_resize": false } });
	expect(query).not.toHaveBeenCalled();
});

it("消息队列和缓存保温显示 schema 标题，修改、放弃和保存沿用表单草稿", async () => {
	const send = vi.fn<AgentSend>().mockResolvedValue(undefined);
	const query = vi.fn();
	await render(<View send={send} query={query} />);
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
	await click(named("放弃"));
	expect(cache().find((choice) => choice.closest("label")?.textContent === "空闲时继续")?.getAttribute("aria-checked")).toBe("true");
	await click(choice);
	await click(choices(steering_mode.title).find((choice) => choice.closest("label")?.textContent === "一次发送全部"));
	await click(named("保存"));
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "settings", changes: { steering_mode: "all", cache_warming: "off" } });
	expect(query).not.toHaveBeenCalled();
});

it("表单改回原值后跟随最新会话设置，不留下旧草稿", async () => {
	const props = { send: vi.fn(), query: vi.fn() };
	await render(<View {...props} />);
	await click(toggle());
	await click(toggle());
	await render(<View {...props} current={{ ...settings, images: { ...settings.images, auto_resize: false } }} />);
	expect(toggle()?.getAttribute("aria-checked")).toBe("false");
	expect(named("保存")?.disabled).toBe(true);
});

it("无修改的源码退出后重新读取文件，不复用旧缓存", async () => {
	const query = vi.fn().mockResolvedValueOnce("{}\n").mockResolvedValueOnce('{"images":{"auto_resize":false}}\n');
	await render(<View send={vi.fn()} query={query} />);
	await click(named("session.jsonc"));
	expect(source()?.defaultValue).toBe("{}\n");
	await click(named("表单"));
	await click(named("session.jsonc"));
	expect(query).toHaveBeenCalledTimes(2);
	expect(source()?.defaultValue).toBe('{"images":{"auto_resize":false}}\n');
	expect(named("保存")?.disabled).toBe(true);
});

it.each([null, ""])("会话源码为 %j 时初始无修改，保存保留读取版本", async (original) => {
	const send = vi.fn<AgentSend>().mockResolvedValue(undefined);
	await render(<View send={send} query={vi.fn().mockResolvedValue(original)} />);
	await click(named("session.jsonc"));
	expect(source()?.defaultValue).toBe("");
	expect(named("保存")?.disabled).toBe(true);
	await input("{}");
	await click(named("保存"));
	expect(send).toHaveBeenCalledExactlyOnceWith({ action: "saveSettingsFile", original, content: "{}" });
});

it("源码跨视图保留草稿，失败不清空，保存和放弃使用精确文本基准", async () => {
	const original = "{}\n";
	const content = '\n{ "images": { "auto_resize": false } }\n';
	const query = vi.fn().mockResolvedValue(original);
	const send = vi.fn<AgentSend>().mockRejectedValueOnce(new Error("保存失败")).mockResolvedValue(undefined);
	await render(<View send={send} query={query} />);
	await click(named("session.jsonc"));
	await input(content);
	await click(named("表单"));
	expect(toggle()?.disabled).toBe(true);
	expect(document.querySelector("output")?.dataset.dirty).toBe("true");
	await click(named("session.jsonc"));
	expect(query).toHaveBeenCalledTimes(1);
	expect(source()?.defaultValue).toBe(content);
	await click(named("保存"));
	expect(source()?.defaultValue).toBe(content);
	expect(named("保存")?.disabled).toBe(false);
	await click(named("保存"));
	expect(send).toHaveBeenLastCalledWith({ action: "saveSettingsFile", original, content });
	expect(named("保存")?.disabled).toBe(true);
	await input(original);
	await click(named("放弃"));
	expect(source()?.defaultValue).toBe(content);
	expect(named("保存")?.disabled).toBe(true);
	await input(`\n${content}`);
	await click(named("保存"));
	expect(send).toHaveBeenLastCalledWith({ action: "saveSettingsFile", original: content, content: `\n${content}` });
});

it("源码语法错误阻止保存和返回表单，放弃恢复原文", async () => {
	await render(<View send={vi.fn()} query={vi.fn().mockResolvedValue("{}\n")} />);
	await click(named("session.jsonc"));
	await input('{"images":');
	expect(named("保存")?.disabled).toBe(true);
	expect(named("表单")?.disabled).toBe(true);
	expect(document.querySelector('[role="alert"]')).not.toBeNull();
	await click(named("放弃"));
	expect(source()?.defaultValue).toBe("{}\n");
	expect(named("表单")?.disabled).toBe(false);
	expect(document.querySelector("output")?.dataset.dirty).toBe("false");
});

it("源码草稿在表单视图放弃后解除表单锁定", async () => {
	await render(<View send={vi.fn()} query={vi.fn().mockResolvedValue("{}")} />);
	await click(named("session.jsonc"));
	await input("\n{}\n");
	await click(named("表单"));
	expect(toggle()?.disabled).toBe(true);
	await click(named("放弃"));
	expect(toggle()?.disabled).toBe(false);
	await click(toggle());
	expect(named("保存")?.disabled).toBe(false);
});

it("源码读取期间禁用编辑，读取失败后允许重试", async () => {
	const pending = Promise.withResolvers<string>();
	const query = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue("{}");
	await render(<View send={vi.fn()} query={query} />);
	await click(named("session.jsonc"));
	expect(toggle()?.disabled).toBe(true);
	expect(named("session.jsonc")?.disabled).toBe(true);
	await act(async () => { pending.reject(new Error("读取失败")); });
	expect(toggle()?.disabled).toBe(false);
	expect(document.querySelector('[role="alert"]')?.textContent).toBe("读取失败");
	await click(named("session.jsonc"));
	expect(source()?.defaultValue).toBe("{}");
});
