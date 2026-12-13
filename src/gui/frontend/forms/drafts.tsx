import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useOperation } from "@/connection/use-operation.ts";

export type DraftPlan = { state: "clean" } | { state: "invalid" } | { state: "ready"; save: () => Promise<void> };
type DraftState = { title: string; blocked: boolean; plan: DraftPlan; discard: () => void };
type RegisteredDraft = {
	blocked: boolean;
	categories: readonly string[];
	state: DraftPlan["state"];
	latest: RefObject<DraftState>;
};
type SetDraft = (id: string, draft: RegisteredDraft | null) => void;

export const SettingsStateContext = createContext<{ setDraft: SetDraft; saving: boolean } | null>(null);
export const SettingsCategoryContext = createContext<string>("appearance");

export function useSettingsDraft(id: string, draft: DraftState & { categories?: readonly string[] }) {
	const context = useContext(SettingsStateContext);
	if (!context) throw new Error("设置编辑器缺少状态上下文");
	const { setDraft, saving } = context;
	const category = useContext(SettingsCategoryContext);
	const { categories, plan, blocked } = draft;
	// 只在保存状态变化时通知设置面板，提交时读取最新编辑内容。
	const latest = useRef(draft);
	useLayoutEffect(() => { latest.current = draft; });
	useLayoutEffect(() => {
		setDraft(id, { blocked, state: plan.state, categories: categories ?? [category], latest });
	}, [id, category, categories, blocked, plan.state, setDraft]);
	useLayoutEffect(() => () => setDraft(id, null), [id, setDraft]);
	return blocked || saving;
}

type Write = { title: string; save: () => Promise<void> };

export function useSettingsCoordinator() {
	const [drafts, setDrafts] = useState(new Map<string, RegisteredDraft>());
	const active = useRef(true);
	useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
	const operation = useOperation(async (writes: Write[]) => {
		const failures: string[] = [];
		// 按文件依次提交，失败项保留草稿，其余项继续保存。关闭后不再发起后续写入。
		for (const draft of writes) {
			if (!active.current) break;
			try { await draft.save(); }
			catch (error) { failures.push(`${draft.title}：${error instanceof Error ? error.message : String(error)}`); }
		}
		return failures;
	});
	const setDraft = useCallback<SetDraft>((id, draft) => {
		setDrafts((previous) => {
			const next = new Map(previous);
			if (draft === null) next.delete(id);
			else next.set(id, draft);
			return next;
		});
	}, []);
	const dirty = [...drafts.values()].filter((draft) => draft.state !== "clean");
	const dirtyPages = new Set(dirty.flatMap((draft) => draft.categories));
	const saving = operation.pending;
	const blocked = dirty.length === 0 || dirty.some((draft) => draft.blocked || draft.state === "invalid");
	function save() {
		if (blocked) return;
		const writes: Write[] = [];
		for (const { latest } of dirty) {
			const { title, plan } = latest.current;
			if (plan.state !== "ready") return;
			writes.push({ title, save: plan.save });
		}
		operation.run(writes);
	}
	const discard = () => operation.reset(() => {
		for (const draft of dirty) draft.latest.current.discard();
	});
	const result = operation.state;
	const error = result.state === "succeeded" && result.value.length ? `未保存：${result.value.join("、")}` : operation.error;
	const status = result.state === "succeeded" && !result.value.length ? "已保存" : "";
	return { setDraft, saving, dirty: dirty.length > 0 || saving, dirtyPages, blocked, status, error, save, discard };
}
