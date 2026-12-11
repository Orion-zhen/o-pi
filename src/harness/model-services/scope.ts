import { modelsAreEqual, type Api, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { minimatch } from "minimatch";

type Chat = Model<Api>;
export interface ScopedModel { model: Chat; thinkingLevel?: ModelThinkingLevel }
export interface ResolvedScope {
	scopedModels: ScopedModel[];
	diagnostics: { type: "warning"; code: "no-match" | "ambiguous" | "invalid-thinking-level"; pattern: string; message: string }[];
}

function bestMatch(text: string, pool: readonly Chat[]) {
	const matches = pool.filter(m => m.id.toLowerCase().includes(text) || m.name?.toLowerCase().includes(text));
	const rank = Math.min(...matches.map(m => m.rank ?? 0));
	const ranked = matches.filter(m => (m.rank ?? 0) === rank);
	const aliases = ranked.filter(m => !/-\d{8}$/.test(m.id));
	const best = (aliases.length ? aliases : ranked).sort((a, b) => b.id.localeCompare(a.id))[0];
	return best ? matches.filter(m => m.id === best.id) : [];
}

function match(text: string, models: readonly Chat[], fuzzy: boolean): Chat[] {
	text = text.trim().toLowerCase();
	if (!text) return [];
	const raw = models.filter(m => m.id.toLowerCase() === text);
	// 服务 ID 本身可以含斜线。最长的已知服务前缀优先于跨服务的裸模型 ID。
	let prefix = "", rest = "";
	for (const m of models) {
		const provider = m.provider.trim().toLowerCase();
		const slash = text.indexOf("/", provider.length);
		if (provider.length <= prefix.length || slash < 0 || text.slice(0, slash).trim() !== provider) continue;
		const id = text.slice(slash + 1).trim();
		if (id) { prefix = provider; rest = id; }
	}
	if (prefix) {
		const pool = models.filter(m => m.provider.trim().toLowerCase() === prefix);
		const named = pool.find(m => m.id.toLowerCase() === rest) ?? raw.find(m => pool.includes(m)) ?? (fuzzy ? bestMatch(rest, pool)[0] : undefined);
		if (named) return [named];
	}
	return raw.length || !fuzzy ? raw : bestMatch(text, models);
}

function splitLevel(text: string) {
	const colon = text.lastIndexOf(":");
	if (colon < 0) return undefined;
	const suffix = text.slice(colon + 1);
	return { base: text.slice(0, colon), suffix, level: MODEL_THINKING_LEVELS.find(level => level === suffix) };
}

/** 全局范围与会话范围从同一份可用模型快照解析，保留顺序和无匹配诊断。 */
export function resolveModelScope(patterns: readonly string[], models: readonly Chat[]): ResolvedScope {
	const scopedModels: ScopedModel[] = [], diagnostics: ResolvedScope["diagnostics"] = [];
	for (const pattern of patterns) {
		let matches: Chat[], level: ModelThinkingLevel | undefined;
		let wildcard = false;
		if (/[*?\[]/.test(pattern)) {
			const thinking = splitLevel(pattern);
			level = thinking?.level;
			const glob = thinking && level ? thinking.base : pattern;
			matches = match(glob, models, false);
			if (!matches.length) {
				wildcard = true;
				matches = models.filter(model => minimatch(`${model.provider}/${model.id}`, glob, { nocase: true }) || minimatch(model.id, glob, { nocase: true }));
			}
		} else {
			let text = pattern.trim();
			matches = match(text, models, true);
			let warning: string | undefined;
			while (!matches.length) {
				const thinking = splitLevel(text);
				if (!thinking) break;
				if (!thinking.level) warning ??= `Invalid thinking level "${thinking.suffix}" in pattern "${text}". Using default instead.`;
				level ??= thinking.level;
				text = thinking.base;
				matches = match(text, models, true);
			}
			if (matches.length && warning) { diagnostics.push({ type: "warning", code: "invalid-thinking-level", message: warning, pattern }); level = undefined; }
		}
		if (!matches.length) diagnostics.push({ type: "warning", code: "no-match", message: `No models match pattern "${pattern}"`, pattern });
		else if (!wildcard && matches.length > 1) {
			const providers = [...new Set(matches.map(m => m.provider))].sort((a, b) => a.localeCompare(b));
			diagnostics.push({ type: "warning", code: "ambiguous", message: `Pattern "${pattern}" matches several providers: ${providers.join(", ")}. Use provider/id to choose one.`, pattern });
		}
		for (const model of matches) if (!scopedModels.some(m => modelsAreEqual(m.model, model))) scopedModels.push({ model, ...(level && { thinkingLevel: level }) });
	}
	return { scopedModels, diagnostics };
}
