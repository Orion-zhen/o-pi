import type { NormalizedBuildSystemPromptOptions as PromptOptions } from "./options.ts";
function renderModel({ id, name, provider }: NonNullable<PromptOptions["model"]>): string {
	const details = name === id ? `provider: ${provider}` : `id: ${id}, provider: ${provider}`;
	return `You are powered by the model ${name} (${details}).`;
}

export function preparedSections(options: PromptOptions): Record<string, string> {
	const { customPrompt, model, cwd, sections } = options;
	if (!customPrompt) throw new Error("提示词尚未装配。");
	const raw = { ...(model && { model: renderModel(model) }), cwd: cwd.replaceAll("\\", "/"), ...sections };
	return { preamble: customPrompt, ...Object.fromEntries(Object.entries(raw).filter(([, value]) => value).map(([name, text]) => [name, `<${name}>\n${text}\n</${name}>`])) };
}
export function diffSystemPromptSections(
	previous: Record<string, string | null>,
	current: Record<string, string>,
): Record<string, string | null> | undefined {
	const patch: Record<string, string | null> = {};
	for (const [name, text] of Object.entries(current)) {
		if (previous[name] !== text) patch[name] = text;
	}
	for (const name of Object.keys(previous)) {
		if (current[name] === undefined) patch[name] = null;
	}
	return Object.keys(patch).length > 0 ? patch : undefined;
}
