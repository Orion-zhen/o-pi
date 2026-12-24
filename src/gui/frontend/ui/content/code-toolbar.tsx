import type { ReactNode } from "react";
import { Check, Copy } from "lucide";
import { MorphIcon } from "morphicons/react";
import { TextMorph } from "../motion/text-morph.tsx";
import { Hint } from "../floating/tooltip.tsx";
import { useClipboard } from "../platform/use-clipboard.ts";

export function CodeToolbar({ text, label, children }: { text: string; label: string; children?: ReactNode }) {
	const { status, copy } = useClipboard();
	return <div className="code-toolbar">
		<Hint content={label}><span>{label}</span></Hint>
		<div className="code-toolbar-actions">
			{children}
			<button type="button" aria-label={`复制${label}`} onClick={() => void copy(text)}>
				<MorphIcon icon={status === "copied" ? Check : Copy} spring="smooth" size="1em" />
				<TextMorph>{status === "error" ? "复制失败" : status === "copied" ? "已复制" : "复制"}</TextMorph>
			</button>
		</div>
	</div>;
}
