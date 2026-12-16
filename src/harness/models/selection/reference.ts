import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { minimatch } from "minimatch";

type Candidate = { provider: string; id: string; name: string; rank?: number };
export type ModelDiagnostic = { code: "no-match" | "ambiguous"; pattern: string; message: string };

function bestMatch<T extends Candidate>(text: string, pool: readonly T[]) {
	const matches = pool.filter(m => m.id.toLowerCase().includes(text) || m.name.toLowerCase().includes(text));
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

export function matchPattern<T extends Candidate>(pattern: string, models: readonly T[]): { matches: T[]; diagnostic?: ModelDiagnostic } {
	const text = pattern.trim();
	const glob = /[*?\[]/.test(text);
	let matches = matchModels(text, models, !glob);
	if (glob && !matches.length) {
		matches = models.filter(model => minimatch(`${model.provider}/${model.id}`, text, { nocase: true }) || minimatch(model.id, text, { nocase: true }));
		if (matches.length) return { matches };
	}
	if (!matches.length) return { matches, diagnostic: { code: "no-match", pattern, message: `No models match pattern "${pattern}"` } };
	if (matches.length === 1) return { matches };
	const providers = [...new Set(matches.map(m => m.provider))].sort((a, b) => a.localeCompare(b));
	return { matches, diagnostic: { code: "ambiguous", pattern,
		message: `Pattern "${pattern}" matches several providers: ${providers.join(", ")}. Use provider/id to choose one.` } };
}

export function resolveModelReference<T extends Candidate>(reference: string, models: readonly T[]) {
	let key = reference;
	let result = matchPattern(key, models);
	const separator = reference.lastIndexOf(":");
	const thinking = !result.matches.length && separator >= 0
		? MODEL_THINKING_LEVELS.find(level => level === reference.slice(separator + 1)) : undefined;
	if (thinking) {
		key = reference.slice(0, separator);
		result = matchPattern(key, models);
	}
	const [model, other] = result.matches;
	if (!model || other) return { key, thinking, model: undefined, error: result.diagnostic?.message ?? `Ambiguous model: ${reference}` };
	return { key, thinking, model };
}
