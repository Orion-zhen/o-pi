import type { WebFetchAnalysisSummary } from "./types.ts";

const MAX_DEFERRED_FRAGMENTS = 64;
const MAX_DEFERRED_DEPTH = 8;
const DECLARATION_SELECTOR = "template[for], template[shadowrootmode], noscript";

interface ExtractedDeferredContent {
	evidence: WebFetchAnalysisSummary["deferredFragments"];
	fragments: DocumentFragment[];
}

/** 顶层声明单独输出，嵌套声明就地展开。整页共享片段和深度上限。 */
export function extractDeferredContent(document: Document): ExtractedDeferredContent {
	const evidence = { discovered: 0, resolved: 0, limited: false };
	const fragments: DocumentFragment[] = [];
	const removed = new Set<Element>();
	let documentIds: Map<string, Element[]> | undefined;

	function targetFor(root: Document | DocumentFragment, declaration: Element, depth: number, claimed: Set<string>) {
		if (++evidence.discovered > MAX_DEFERRED_FRAGMENTS) {
			evidence.limited = true;
			return;
		}
		const noscript = declaration.localName === "noscript";
		const mode = declaration.getAttribute("shadowrootmode")?.trim().toLowerCase();
		const id = declaration.getAttribute("for")?.trim();
		if (!noscript && mode !== undefined && id !== undefined) return;
		if (depth >= MAX_DEFERRED_DEPTH) {
			evidence.limited = true;
			return;
		}
		if (noscript) return declaration;
		if (mode !== undefined) return mode === "open" || mode === "closed" ? declaration : undefined;
		if (!id || claimed.has(id)) return;
		// 文档最后统一移除节点，片段内的 ID 则可能随前面的替换而变化。
		const matches = root === document
			? (documentIds ??= Map.groupBy(document.querySelectorAll("[id]"), element => element.id)).get(id)
			: [...root.querySelectorAll("[id]")].filter(element => element.id === id);
		if (matches?.length !== 1) return;
		const [target] = matches;
		if (!target?.parentNode || target.contains(declaration)) return;
		if (root === document && (target === document.documentElement || target === document.head || target === document.body)) return;
		claimed.add(id);
		return target;
	}

	function expand(root: Document | DocumentFragment, depth: number, claimed: Set<string>) {
		const topLevel = root === document;
		const declarations = [...root.querySelectorAll(DECLARATION_SELECTOR)]
			.filter(node => !node.parentElement?.closest(DECLARATION_SELECTOR));
		for (const declaration of declarations) {
			const noscript = declaration.localName === "noscript";
			if (topLevel && noscript && !document.body.contains(declaration)) continue;
			if (topLevel) removed.add(declaration);

			const target = targetFor(root, declaration, depth, claimed);
			if (!target) {
				if (!topLevel) declaration.remove();
				continue;
			}

			const template = noscript ? document.createElement("template") : declaration as HTMLTemplateElement;
			if (noscript) template.innerHTML = declaration.innerHTML;
			const fragment = template.content.cloneNode(true) as DocumentFragment;
			expand(fragment, depth + 1, noscript && !topLevel ? claimed : new Set());
			evidence.resolved++;
			if (topLevel) {
				removed.add(target);
				fragments.push(fragment);
			} else {
				target.replaceWith(fragment);
				if (target !== declaration) declaration.remove();
			}
		}
	}

	expand(document, 0, new Set());
	for (const node of removed) node.remove();
	return { evidence, fragments };
}
