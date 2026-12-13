import { modelsAreEqual, type Api, type Model } from "@earendil-works/pi-ai";
import { minimatch } from "minimatch";

type Chat = Model<Api>;
export interface ResolvedScope {
	scopedModels: Chat[];
	diagnostics: { type: "warning"; code: "no-match" | "ambiguous"; pattern: string; message: string }[];
}

type Candidate = Pick<Chat, "provider" | "id" | "name"> & { rank?: number };

function bestMatch<T extends Candidate>(text: string, pool: readonly T[]) {
	const matches = pool.filter(m => m.id.toLowerCase().includes(text) || m.name?.toLowerCase().includes(text));
	const rank = Math.min(...matches.map(m => m.rank ?? 0));
	const ranked = matches.filter(m => (m.rank ?? 0) === rank);
	const aliases = ranked.filter(m => !/-\d{8}$/.test(m.id));
	const best = (aliases.length ? aliases : ranked).sort((a, b) => b.id.localeCompare(a.id))[0];
	return best ? matches.filter(m => m.id === best.id) : [];
}

export function matchModels<T extends Candidate>(text: string, models: readonly T[], fuzzy = false): T[] {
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

/** 全局范围与会话范围从同一份可用模型快照解析，保留顺序和无匹配诊断。 */
export function resolveModelScope(patterns: readonly string[], models: readonly Chat[]): ResolvedScope {
	const scopedModels: Chat[] = [], diagnostics: ResolvedScope["diagnostics"] = [];
	for (const pattern of patterns) {
		const text = pattern.trim();
		const glob = /[*?\[]/.test(text);
		let matches = matchModels(text, models, !glob);
		const wildcard = glob && !matches.length;
		if (wildcard) {
			matches = models.filter(model => minimatch(`${model.provider}/${model.id}`, text, { nocase: true }) || minimatch(model.id, text, { nocase: true }));
		}
		if (!matches.length) diagnostics.push({ type: "warning", code: "no-match", message: `No models match pattern "${pattern}"`, pattern });
		else if (!wildcard && matches.length > 1) {
			const providers = [...new Set(matches.map(m => m.provider))].sort((a, b) => a.localeCompare(b));
			diagnostics.push({ type: "warning", code: "ambiguous", message: `Pattern "${pattern}" matches several providers: ${providers.join(", ")}. Use provider/id to choose one.`, pattern });
		}
		for (const model of matches) if (!scopedModels.some(m => modelsAreEqual(m, model))) scopedModels.push(model);
	}
	return { scopedModels, diagnostics };
}
