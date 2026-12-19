import { useMemo, useState } from "react";
import { configDraftText } from "./config-text.ts";
import type { DraftPlan } from "./drafts.tsx";

type Parsed = { value: unknown; error: string };

/** 源码编辑保留格式修改，保存成功或放弃时重置标记。 */
export function useTextConfigDraft<P extends Parsed>(initial: string | null, template: string, {
	parse, changed, save, emptyAsTemplate = false,
}: {
	parse: (text: string) => P;
	changed: (before: P["value"], after: P["value"]) => boolean;
	save: (original: string | null, content: string) => Promise<void>;
	emptyAsTemplate?: boolean;
}) {
	const [document, setDocument] = useState(() => configDraftText(initial, template));
	const [draft, change] = useState(document.content);
	const [sourceEdited, setSourceEdited] = useState(false);
	const baseline = emptyAsTemplate ? document.formText : document.content;
	const saved = useMemo(() => parse(baseline), [parse, baseline]);
	const parsed = useMemo(() => draft === document.content ? saved : parse(draft), [draft, document.content, saved, parse]);
	const dirty = useMemo(() => draft !== document.content && (sourceEdited || changed(saved.value, parsed.value)),
		[draft, document.content, sourceEdited, changed, saved, parsed.value]);
	function changeSource(content: string) {
		change(content);
		setSourceEdited(content !== document.content);
	}
	const plan: DraftPlan = !dirty ? { state: "clean" } : parsed.error || parsed.value === undefined ? { state: "invalid" } : {
		state: "ready", save: async () => {
			await save(document.original, draft);
			setDocument(configDraftText(draft, template));
			setSourceEdited(false);
		},
	};
	return { draft, saved, parsed, dirty, plan, change, changeSource, discard: () => changeSource(document.content) };
}
