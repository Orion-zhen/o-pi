import { useState } from "react";
import { configDraftText } from "./config-text.ts";

/** 源码编辑保留格式修改，保存成功或放弃时重置标记。 */
export function useTextConfigDraft(initial: string | null, template: string) {
	const [document, setDocument] = useState(() => configDraftText(initial, template));
	const [draft, change] = useState(document.content);
	const [sourceEdited, setSourceEdited] = useState(false);
	return {
		document, draft, change, sourceEdited,
		changeSource(content: string) {
			change(content);
			setSourceEdited(content !== document.content);
		},
		discard() {
			change(document.content);
			setSourceEdited(false);
		},
		markSaved() {
			setDocument(configDraftText(draft, template));
			setSourceEdited(false);
		},
	};
}
