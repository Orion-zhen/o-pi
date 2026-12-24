import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useOperation } from "@/connection/use-operation.ts";
import { equalConfigValues } from "../../../harness/config/values.ts";

export type DraftPlan = { state: "clean" } | { state: "invalid" } | { state: "ready"; save: (canContinue: () => boolean) => Promise<void> };
type DraftState = { title: string; blocked: boolean; plan: DraftPlan; discard: () => void; categories?: readonly string[] };
type RegisteredDraft = {
	title: string;
	blocked: boolean;
	categories: readonly string[];
	dirty: boolean;
	latest: RefObject<DraftState | null>;
};
type SetDraft = (id: string, draft: RegisteredDraft | null) => void;

export const SettingsStateContext = createContext<{ setDraft: SetDraft; saving: boolean } | null>(null);
export const SettingsCategoryContext = createContext<string>("appearance");

export function useSettingsState() {
	const context = useContext(SettingsStateContext);
	if (!context) throw new Error("设置编辑器缺少状态上下文");
	return context;
}

export function useSettingsDraft(id: string, draft: DraftState) {
	const { setDraft, saving } = useSettingsState();
	const category = useContext(SettingsCategoryContext);
	const latest = useRef<DraftState | null>(null);
	useLayoutEffect(() => {
		const previous = latest.current;
		latest.current = draft;
		const { title, categories, plan, blocked } = draft;
		if (previous?.title === title && previous.blocked === blocked && previous.plan.state === plan.state && equalConfigValues(previous.categories, categories)) return;
		setDraft(id, { title, blocked: blocked || plan.state === "invalid", dirty: plan.state !== "clean", categories: categories ?? [category], latest });
	});
	useLayoutEffect(() => () => {
		latest.current = null;
		setDraft(id, null);
	}, [id, category, setDraft]);
	return draft.blocked || saving;
}

export function useSettingsCoordinator() {
	// 按挂载顺序保存，不按编辑顺序。未修改的表单也要占位。
	const drafts = useRef(new Map<string, RegisteredDraft>());
	const [summary, setSummary] = useState(() => ({ dirtyPages: new Set<string>(), blocked: false }));
	const operation = useOperation(async (writes: RegisteredDraft[]) => {
		const failures: string[] = [];
		// 排队期间可能断连或切换会话，轮到该文件时再检查草稿是否可提交。
		for (const { latest, title } of writes) {
			const draft = latest.current;
			if (draft?.plan.state === "clean") continue;
			if (!draft || draft.blocked || draft.plan.state !== "ready") { failures.push(title); continue; }
			try { await draft.plan.save(() => latest.current?.blocked === false); }
			catch (error) { failures.push(`${title}：${error instanceof Error ? error.message : String(error)}`); }
		}
		return failures;
	});
	const setDraft = useCallback<SetDraft>((id, draft) => {
		const previous = drafts.current.get(id);
		if (draft) drafts.current.set(id, draft);
		else drafts.current.delete(id);
		if (!previous?.dirty && !draft?.dirty) return;

		const dirtyPages = new Set<string>();
		let blocked = false;
		for (const item of drafts.current.values()) {
			if (!item.dirty) continue;
			blocked ||= item.blocked;
			for (const page of item.categories) dirtyPages.add(page);
		}
		setSummary(last => last.blocked === blocked && last.dirtyPages.size === dirtyPages.size && last.dirtyPages.isSubsetOf(dirtyPages)
			? last : { dirtyPages, blocked });
	}, []);
	const dirtyDrafts = () => [...drafts.current.values()].filter(draft => draft.dirty);
	const { dirtyPages } = summary;
	const dirty = dirtyPages.size > 0;
	const saving = operation.pending;
	const blocked = !dirty || summary.blocked;
	function save() {
		if (!blocked) void operation.run(dirtyDrafts());
	}
	const discard = () => operation.reset(() => {
		for (const draft of dirtyDrafts()) draft.latest.current?.discard();
	});
	const result = operation.state;
	const error = result.state === "succeeded" && result.value.length ? `未保存：${result.value.join("、")}` : operation.error;
	const status = result.state === "succeeded" && !result.value.length ? "已保存" : "";
	return { setDraft, saving, dirty: dirty || saving, dirtyPages, blocked, status, error, save, discard };
}
