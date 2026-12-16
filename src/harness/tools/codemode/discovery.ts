import assert from "node:assert/strict";
import { type CodemodeTool, findToolNamed, pendingNamespaceOf } from "@earendil-works/pi-codemode";
import { DISCOVERY_GLOBALS, type DiscoveryGlobal, discover, namedNamespaces } from "@earendil-works/pi-codemode/discovery";
import { scriptNamespaces, toCodemodeDeclaration, type PendingNamespace, type ScriptContext } from "./tool.ts";

/** 脚本启动时固定访问范围，查询和调用时读取最新的工具定义。 */
export function scriptDirectory(ctx: ScriptContext) {
	const { tools, pending } = ctx;
	const initial = new Set(tools.map(tool => tool.name));
	const pendingByName = new Map(pending.map(ns => [ns.name, ns]));
	const pendingNamespaces = [...pendingByName.keys()];
	const scope = { namespaces: scriptNamespaces(tools, pending), tools: [] };
	const visibleTools = () => ctx.tools.filter(tool => initial.has(tool.name) ||
		(tool.namespace && pendingByName.has(tool.namespace.name)));

	async function resolvePending(name: string, signal: AbortSignal) {
		// SDK 只把属于启动时待连接命名空间的调用交给 executePending。
		const namespace = pendingNamespaceOf(name, pendingNamespaces);
		const entry = namespace && pendingByName.get(namespace);
		assert(entry);
		await entry.wait(signal);
		const available = ctx.tools.filter(tool => tool.namespace?.name === namespace);
		const match = findToolNamed(available, name);
		if (match) return match.name;
		const listed = available.slice(0, 10).map(t => t.name).join(", ");
		throw new Error(`${namespace} has no such tool: ${name}.${listed ? ` Available: ${listed}` : ""}`);
	}

	function namedPending(global: DiscoveryGlobal, args: unknown[]) {
		const waiting = new Set<PendingNamespace>();
		// SDK 返回所有前缀。每个参数只选最长匹配，避免 docs 阻塞 docs__admin。
		const requests = global === "api" ? args.flat().map(arg => [arg]) : [args];
		for (const request of requests) {
			const matches = namedNamespaces(scope, global, request);
			if (!matches.length) continue;
			const longest = Math.max(...matches.map(ns => ns.name.length));
			for (const ns of matches) {
				const entry = pendingByName.get(ns.name);
				if (entry && ns.name.length === longest) waiting.add(entry);
			}
		}
		return [...waiting];
	}

	const globals: CodemodeTool[] = DISCOVERY_GLOBALS.map(name => ({
		name, spread: true,
		async execute(args, { signal }) {
			const input = args as unknown[];
			if (pending.length) await Promise.all(namedPending(name, input).map(ns => ns.wait(signal)));
			const current = visibleTools();
			const connecting = ctx.pending.filter(ns => pendingByName.has(ns.name));
			return discover({ tools: current.map(toCodemodeDeclaration), namespaces: scriptNamespaces(current, connecting) }, name, input);
		},
	}));
	return { tools, pendingNamespaces, resolvePending, globals };
}
