import { buildSessionTree, messageText } from "../../client/chat/session-tree.ts";
import type { HistoryEntry } from "../../protocol/messages.ts";
import { bold, line } from "../ui/theme.ts";
import type { Workbench } from "../workbench/workbench.ts";

interface Branch {
	entry: HistoryEntry;
	text: string;
	user: boolean;
	children: Branch[];
}

function openBranch(ui: Workbench, { entry: { id: entryId, label }, text, user }: Branch) {
	const content = { title: label || `消息 ${entryId}`, text };
	const { popups, snapshot } = ui;
	if (!snapshot || snapshot.remoteDisconnected) return popups.show({ kind: "text", ...content });
	popups.show({
		kind: "menu", ...content, choices: [
			{ kind: "action", label: "切换到此处", run: () => ui.navigate({ action: "navigate", entryId, summarize: false }) },
			...(user ? [{ kind: "action" as const, label: "创建分支并编辑", run: () => ui.navigate({ action: "fork", entryId }) }] : []),
			{ kind: "action", label: "总结后切换", run: () => popups.show({
				kind: "field", title: "总结要求", placeholder: "留空使用默认总结指令",
				submit: value => {
					const customInstructions = value.trim();
					ui.navigate({ action: "navigate", entryId, summarize: true, ...(customInstructions && { customInstructions }) });
				},
			}) },
			{ kind: "action", label: "编辑标签", run: () => popups.show({
				kind: "field", title: "分支标签", initial: label ?? "", placeholder: "留空清除标签",
				submit: value => ui.send({ action: "label", entryId, label: value.trim() }),
			}) },
		],
	});
}

export function branchRows(ui: Workbench, questions: boolean, query: string | undefined, selected: string | undefined) {
	if (!ui.history) return { rows: [], index: 0 };
	const { entries, leafId } = ui.history;
	const { accent, muted, rule, teal, warning } = ui.theme;
	const parents = new Map(entries.map(entry => [entry.id, entry.parentId]));
	const active = new Set<string>();
	for (let id = leafId; id; id = parents.get(id) ?? null) active.add(id);

	const words = query && query.split(/\s+/);
	let current: string | undefined;
	const roots = buildSessionTree<Branch>(entries, leafId, (entry, message) => {
		const user = message.role === "user";
		if (questions && !user) return;
		const text = messageText(message, "preview") || (message.role === "assistant" && message.errorMessage) || message.role;
		if (words) {
			const search = ((entry.label ?? "") + " " + text).toLowerCase();
			if (!words.every(word => search.includes(word))) return;
		}
		if (active.has(entry.id)) current = entry.id;
		return { entry, text, user, children: [] };
	});

	const stack: { node: Branch; prefix: string; indent: string }[] = [];
	function push(nodes: Branch[], indent: string) {
		// 当前路径排在最前。只有分叉时增加缩进，深层分支仅保留最近四级引导线。
		if (nodes.length > 1) nodes.sort((a, b) => Number(active.has(b.entry.id)) - Number(active.has(a.entry.id)));
		for (const [i, node] of nodes.reverse().entries()) {
			if (nodes.length === 1) stack.push({ node, prefix: indent, indent });
			else stack.push({ node, prefix: indent + (i ? "├─ " : "└─ "), indent: (indent + (i ? "│  " : "   ")).slice(-12) });
		}
	}

	const rows = [];
	const visible = new Map<string, number>();
	push(roots, "");
	for (let next = stack.pop(); next; next = stack.pop()) {
		const { node, prefix, indent } = next;
		const { entry: { id, label }, text, user } = node;
		const mark = id === current ? accent("● ") : active.has(id) ? accent("• ") : muted("· ");
		const tag = label ? warning(`[${line(label)}] `) : "";
		const title = line(text).trim();
		visible.set(id, rows.length);
		rows.push({
			value: id, label: rule(prefix) + mark + (user ? teal("你 ") : "") + tag + (id === current ? bold(title) : title),
			run: () => openBranch(ui, node),
		});
		push(node.children, indent);
	}
	while (selected && !visible.has(selected)) selected = parents.get(selected) ?? undefined;
	const index = visible.get(selected ?? current ?? "") ?? (query ? 0 : rows.length - 1);
	return { rows, index };
}
