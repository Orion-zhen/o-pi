import path from "node:path";
import type { SyntaxNode } from "../../../../platform/syntax-tree/types.ts";
import type { ShellUnit } from "../../types.ts";
import { knownDirectories, UNKNOWN_DIRECTORY, type BashAnalysisContext } from "./branches.ts";
import { resolveShellWord } from "./command.ts";
import { displayTemporaryPath, resolvePathCandidates } from "./state.ts";
import { normalizeSource, requiredField } from "./syntax.ts";

function pathSuffix(value: string): string | undefined {
	const parts = value.split("/");
	if (!parts.at(-1) || parts.at(-1) === "." || parts.some(part => part === ".." || !/^[\p{L}\p{M}\p{N}_. @%+=,-]*$/u.test(part))) return;
	return parts.filter(part => part && part !== ".").join("/");
}

export function redirectUnits(node: SyntaxNode, context: BashAnalysisContext): ShellUnit[] {
	const operator = node.children.find(child => !child.isNamed)?.text;
	if (operator === "<") {
		const file = resolveShellWord(requiredField(node, "destination"), context, "redirect");
		if (!file?.value) return [];
		return [{ action: "execute", target: { kind: "command", value: normalizeSource(node.text) }, remember: false,
			commands: [[operator, file.value]], directories: knownDirectories(context.cwd) }];
	}
	if (operator === ">&") {
		if (node.childForFieldName("descriptor") !== null) return [];
	} else if (!operator || ![">", ">>", ">|", "&>", "&>>"].includes(operator)) return [];
	const destination = requiredField(node, "destination");
	if (destination.type === "process_substitution") return [];

	function uncertain(suffix?: string): ShellUnit {
		if (suffix) return { action: "write_redirect", target: { kind: "path-suffix", value: suffix }, remember: false };
		return { action: "write_redirect", target: { kind: "command", value: normalizeSource(node.text) }, analysisFact: "shell.run-opaque-input", remember: false };
	}
	const resolved = resolveShellWord(destination, context, context.simpleSites?.has(node.id) ? "numeric-redirect" : "redirect");
	if (!resolved?.value) return [uncertain()];
	const value = resolved.value;
	if (value.startsWith(UNKNOWN_DIRECTORY.value)) {
		const tail = value.slice(UNKNOWN_DIRECTORY.value.length);
		return [uncertain(tail.startsWith("/") ? pathSuffix(tail) : undefined)];
	}
	if (operator === ">&" && (value === "-" || /^\d+$/u.test(value))) return [];
	if (context.pathApi.sep === "\\" && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")) {
		if (value.includes("\0")) return [uncertain()];
		return [{ action: "write_redirect", target: { kind: "path", value: path.posix.resolve(value), shape: "unmapped" }, remember: false }];
	}
	return context.cwd.flatMap(cwd => resolvePathCandidates(resolved, cwd, context).map((target): ShellUnit => {
		if (!target) return uncertain(cwd.value === UNKNOWN_DIRECTORY.value && context.plainBindings && context.pathApi.sep === "/" ? pathSuffix(value) : undefined);
		return {
			action: "write_redirect",
			target: { kind: "path", value: displayTemporaryPath(target.value),
				...(target.generated && { shape: target.generated }) },
			...(target.temporary ? { effect_scope: "temporary" } : {}), remember: target.generated === undefined,
		};
	}));
}
