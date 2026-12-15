import { describe, expect, it } from "vitest";
import { SessionViews } from "../../../../../src/gui/frontend/features/sessions/session-views.ts";

describe("会话视图记忆", () => {
	const file = { id: 2, name: "notes.txt", text: "附件", size: 6 };
	it.each(["", "已有草稿\n继续编辑"])("队列回填合并最新草稿并保留附件和发送模式：%j", (text) => {
		const views = new SessionViews();
		const view = views.open({ id: "a", path: "/a.jsonl" });
		const image = { id: 1, data: "image", mimeType: "image/png" as const };
		views.update(view, (draft) => ({ ...draft, text, images: [image], files: [file], behavior: "followUp" }));
		views.open({ id: "b", path: "/b.jsonl" });
		views.writeDraft("a", "引导消息\n\n跟进消息", "prepend");
		expect(view.draft).toEqual({ text: `引导消息\n\n跟进消息${text ? `\n\n${text}` : ""}`, images: [image], files: [file], behavior: "followUp" });
		expect(views.get("b")?.draft.text).toBe("");
	});

	it("取回纯图片消息时保留原草稿并为每张图片分配独立 ID", () => {
		const views = new SessionViews();
		const view = views.open({ id: "a", path: "/a.jsonl" });
		const image = { data: "queued", mimeType: "image/png" as const };
		views.update(view, () => ({ text: "草稿", images: [{ ...image, id: 100, data: "draft" }] }));
		views.writeDraft(view.id, "", "prepend", [image, image]);
		expect(view.draft.text).toBe("草稿");
		expect(view.draft.images.map(item => item.data)).toEqual(["queued", "queued", "draft"]);
		expect(new Set(view.draft.images.map(item => item.id)).size).toBe(3);
	});

	it("编辑器只收到本会话草稿变更，关闭订阅后不再通知", () => {
		const views = new SessionViews();
		const a = views.open({ id: "a", path: "/a.jsonl" });
		const b = views.open({ id: "b", path: "/b.jsonl" });
		const changes: string[] = [];
		const unsubscribe = views.subscribe(a, () => changes.push(a.draft.text));
		views.writeDraft(b.id, "后台草稿");
		views.writeDraft(a.id, "当前输入");
		expect(changes).toEqual(["当前输入"]);
		unsubscribe();
		views.writeDraft(a.id, "新输入");
		expect(changes).toEqual(["当前输入"]);
	});
	it("重置会话只转移最新草稿和附件，不继承旧视图状态", () => {
		const views = new SessionViews();
		const old = views.open({ id: "old", path: "/old.jsonl" });
		const image = { id: 1, data: "image", mimeType: "image/png" as const };
		views.update(old, (draft) => ({ ...draft, text: "尚未同步的草稿", images: [image], files: [file] }));
		old.disclosures.set("skill", true);
		old.position = { top: 120, follow: false };
		const fresh = views.open({ id: "fresh", path: "/fresh.jsonl" }, old.id);
		views.remove({ type: "sessionsDeleted", ids: [old.id], paths: [] });
		expect(fresh.draft).toMatchObject({ text: "尚未同步的草稿", images: [image], files: [file] });
		expect(fresh.disclosures.get("skill")).toBeUndefined();
		expect(fresh.position).toBeUndefined();
	});
	it("切换后复用草稿、附件、折叠状态和阅读位置", () => {
		const views = new SessionViews();
		const a = views.open({ id: "a", path: "/a.jsonl" });
		const image = { id: 1, data: "image", mimeType: "image/png" as const };
		views.update(a, (draft) => ({ ...draft, text: "草稿 A", images: [image], files: [file] }));
		a.disclosures.set("reply-a", true);
		a.position = { top: 120, follow: false };
		views.open({ id: "b", path: "/b.jsonl" });
		const again = views.open({ id: "a", path: "/a.jsonl" });
		expect(again).toBe(a);
		expect(again.draft).toMatchObject({ text: "草稿 A", images: [image], files: [file] });
		expect(again.disclosures.get("reply-a")).toBe(true);
		expect(again.position).toEqual({ top: 120, follow: false });
	});
	it("会话删除后，迟到的发送失败不再恢复草稿", () => {
		const views = new SessionViews();
		const view = views.open({ id: "a", path: "/a.jsonl" });
		views.remove({ type: "sessionsDeleted", ids: ["a"], paths: [view.path] });
		views.update(view, (draft) => ({ ...draft, text: "失败后恢复草稿" }));
		expect(view.draft.text).toBe("");
		expect(views.get(view.id)).toBeUndefined();
	});
	it("后端重启后仍能按实际删除路径清理，未删除的会话保持原记录", () => {
		const views = new SessionViews();
		views.open({ id: "a", path: "/a.jsonl" });
		const b = views.open({ id: "b", path: "/b.jsonl" });
		expect(views.remove({ type: "sessionsDeleted", ids: [], paths: ["/a.jsonl"] })).toEqual(["a"]);
		expect(views.get("a")).toBeUndefined();
		expect(views.get("b")).toBe(b);
	});
});
