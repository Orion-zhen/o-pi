import { CODEMODE_DOCS_PATH, toCodemodeDeclaration, type ScriptContext, type CodemodeToolInput, type CodemodeToolDetails, type CodemodeStoreEntryData } from "../codemode/tool.ts";
import { CODEMODE_DESCRIPTION, codemodeSection } from "@earendil-works/pi-codemode/discovery";
import { CODEMODE_SOURCE_GRAMMAR } from "@earendil-works/pi-codemode/source";
import type { DiscoveryLoadout } from "./directory.ts";
import type { ToolInfo } from "./directory.ts";
import { Type } from "typebox";
import { isIndirectExposure } from "./search.ts";

const parameters = Type.Object({ code: Type.String({ description: "Raw JavaScript source." }) });

export class ScriptDirectory {
	private listed: Set<string> | undefined;
	private hidden = new Set<string>();
	hasUnlistedDirect = false;
	get hiddenNames(): ReadonlySet<string> { return this.hidden; }

	section(tools: ToolInfo[], active: ReadonlySet<string>, budget: number | undefined, record: boolean) {
		const direct = new Set(tools.filter(t => t.exposure === "direct" && active.has(t.name)).map(t => t.name));
		if (record) this.listed = direct;
		if (!active.has("codemode")) return;
		const listed = tools.filter(t => direct.has(t.name) || isIndirectExposure(t.exposure));
		const namespaces = new Map(listed.flatMap(t => t.namespace ? [[t.namespace.name, t.namespace] as const] : []));
		return codemodeSection({ namespaces: [...namespaces.values()], tools: listed.filter(t => t.exposure !== "deferred").map(t => {
			return { ...toCodemodeDeclaration(t, t.promptGuidelines), ...(t.namespace && { namespace: t.namespace.name }) };
		}) }, budget !== undefined && Number.isFinite(budget) && budget >= 0 ? budget : 0, direct);
	}

	prepare({ declared, getExposure }: Pick<DiscoveryLoadout, "declared" | "getExposure">) {
		this.hidden = new Set(declared.map(t => t.name).filter(name => {
			const exposure = getExposure(name);
			return isIndirectExposure(exposure) || (exposure === "direct" && (this.listed?.has(name) ?? true));
		}));
		this.hasUnlistedDirect = declared.some(t => getExposure(t.name) === "direct" && !this.hidden.has(t.name));
		return { hiddenDeclarations: [...this.hidden] };
	}

	blockDirect(name: string) {
		if (name === "tool_search") return { block: true, reason: "Use api() inside a codemode script." };
		if (this.hidden.has(name)) return { block: true, reason: "Codemode is active. Call this tool from a codemode script." };
	}
}

export function scriptTool(getAllTools: () => ToolInfo[], appendEntry: (name: string, data: CodemodeStoreEntryData) => void) {
	return {
		name: "codemode", label: "codemode", parameters, defaultActive: false, exposure: "model-only" as const,
		description: `${CODEMODE_DESCRIPTION}\n\`models\`: classifiers and image generation, described in the same file. When a script does not work as described: ${CODEMODE_DOCS_PATH}.`,
		promptSnippet: "Run JavaScript that calls other tools",
		promptGuidelines: ["Use codemode to batch independent tool calls (Promise.allSettled), chain them, or filter large output, instead of many separate calls."],
		reachesTools({ code }: Record<string, unknown>): "all" | string[] {
			if (typeof code !== "string") return [];
			if (/\b(api\s*\(|(searchTools|describeNamespace|describeTool|ALL_TOOLS)\b)/.test(code)) return "all";
			return (code.match(/\w+(?:\s*\.\s*\w+)*/g) ?? []).map(chain => chain.replace(/\s*\.\s*/g, "__"));
		},
		constrainedSampling: { type: "grammar" as const, variants: { openai_lark: CODEMODE_SOURCE_GRAMMAR } },
		async execute(id: string, input: CodemodeToolInput, signal: AbortSignal | undefined, update: import("@earendil-works/pi-agent-core").AgentToolUpdateCallback<CodemodeToolDetails> | undefined, ctx: ScriptContext) {
			const { executeCodemode } = await import("../codemode/execute.ts");
			return executeCodemode(id, input, signal, update, ctx, { appendEntry,
				getToolNamespace: name => getAllTools().find(t => t.name === name)?.namespace,
				getToolGuidelines: () => new Map(getAllTools().map(t => [t.name, t.promptGuidelines ?? []])),
			});
		},
	};
}
