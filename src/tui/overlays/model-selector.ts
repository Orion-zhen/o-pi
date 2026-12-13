import { modelCatalog, modelKey, modelSearch } from "../../client/model-catalog.ts";
import type { ClientAction } from "../../protocol/actions.ts";
import type { ModelInfo, SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { Choice, ChoiceList } from "../ui/choices.ts";
import type { MenuContent } from "../ui/popup.ts";
import type { Workbench } from "../workbench/workbench.ts";

type Send = Workbench["send"];

const thinking = {
	off: "关闭思考", minimal: "极简思考", low: "轻度思考", medium: "适度思考",
	high: "深入思考", xhigh: "更深入的思考", max: "最高思考强度",
};

function select(action: ClientAction, send: Send) {
	return {
		kind: "pick" as const,
		run: () => send(action),
		setDefault: () => send(action, { action: "persistDefaultModel" }),
	};
}

export function thinkingSelector(snapshot: SessionSnapshot, send: Send, fallback: Choice): MenuContent {
	return {
		kind: "menu", title: "思考级别", search: "筛选思考级别",
		choices: snapshot.model ? snapshot.model.thinking.levels.map(level => ({
			label: level, checked: snapshot.thinking === level, isDefault: snapshot.defaultModel.thinking === level,
			description: thinking[level], detail: "Shift+Tab  在会话中循环切换思考级别",
			...select({ action: "thinking", level }, send),
		})) : [fallback],
	};
}

function modelRow(model: ModelInfo, snapshot: SessionSnapshot) {
	const { provider, id, label, name, contextWindow, rank } = model;
	const detail = [name, label, "上下文 " + contextWindow.toLocaleString("en-US")].filter(Boolean).join("  ·  ");
	return {
		id: modelKey(model), label: id, description: `[${provider}]`, detail, rank: rank ?? 0,
		isDefault: snapshot.defaultModel.provider === provider && snapshot.defaultModel.id === id,
	};
}

export function modelSelector(snapshot: SessionSnapshot, send: Send, login: Choice): MenuContent {
	const { model, models } = snapshot;
	const item = (entry: ModelInfo) => ({
		...modelRow(entry, snapshot), checked: model?.provider === entry.provider && model.id === entry.id,
		...select({ action: "model", provider: entry.provider, id: entry.id }, send),
	});
	const { scoped } = modelCatalog(snapshot);
	const priority = (row: ReturnType<typeof item>) => row.checked ? 0 : row.isDefault ? 1 : 2;
	const choices = modelSearch("").catalog(models).map(item).sort((a, b) => priority(a) - priority(b));
	return {
		kind: "menu", title: "选择模型", search: "筛选模型、服务或标签", choices: [...choices, login],
		...(scoped.length && { scoped: scoped.map(item) }),
	};
}

export function scopedModelSelector(snapshot: SessionSnapshot, send: Send): MenuContent {
	const { available, scoped } = modelCatalog(snapshot);
	const ids = snapshot.scopedModels;
	const included = new Set(ids);
	const update = (models: string[]) => send({ action: "scopeModels", models });
	const change = (targets: string[], add: boolean) => {
		const selection = new Set(targets);
		update([...(add ? included.union(selection) : included.difference(selection))]);
	};
	// 已配置但暂不可用的模型留在原位，只有用户明确移除时才删掉。
	const ordered = [...ids, ...available.keys().filter(id => !included.has(id))];
	const choices = ordered.map((id): Choice => {
		const model = available.get(id);
		const checked = included.has(id);
		const toggle = { kind: "toggle" as const, checked, run: () => change([id], !checked) };
		if (!model) return { ...toggle, id, label: id, description: "不可用", detail: "该模型不可用，可从常用列表中移除。" };
		const row = modelRow(model, snapshot);
		if (snapshot.model && modelKey(snapshot.model) === id) row.description += "  · 当前";
		return { ...row, ...toggle, use: () => send({ action: "model", provider: model.provider, id: model.id }) };
	});
	function shortcut(key: string, list: ChoiceList) {
		const id = list.current?.id;
		if (!id) return false;
		if (key === "ctrl+a" || key === "ctrl+x") {
			change(list.choices.flatMap(choice => choice.id ?? []), key === "ctrl+a");
		} else if (key === "ctrl+p") {
			const provider = available.get(id)?.provider;
			const group = snapshot.models.filter(model => model.provider === provider).map(modelKey);
			if (group.length) change(group, !group.every(key => included.has(key)));
		} else if (key === "alt+up" || key === "alt+down") {
			const index = ids.indexOf(id);
			const next = index + (key === "alt+up" ? -1 : 1);
			if (index < 0 || next < 0 || next >= ids.length) return true;
			update(ids.toSpliced(index, 1).toSpliced(next, 0, id));
		} else return false;
		return true;
	}
	return {
		kind: "menu", title: `常用模型  ·  已选 ${scoped.length}${snapshot.modelScopeChanged ? "  · 未保存" : ""}`,
		search: "按模型或服务筛选", spaceInSearch: true, choices, shortcut,
		hint: "Ctrl+A 全选   Ctrl+X 清空   Ctrl+P 同服务   Alt+↑↓ 排序",
		...(snapshot.modelScopeChanged && { save: { label: "保存常用", run: () => send({ action: "persistModels" }) } }),
	};
}
