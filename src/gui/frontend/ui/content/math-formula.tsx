import { memo, useMemo } from "react";
import { renderFormula } from "./math-renderer.ts";

export default memo(function MathFormula({ tex, source, display }: { tex: string; source: string; display: boolean }) {
	const html = useMemo(() => renderFormula(tex, display), [tex, display]);
	const className = display ? "math-formula math-display" : "math-formula";
	return html === undefined ? <span className={className}>{source}</span>
		: <span className={className} role="math" aria-label={tex} dangerouslySetInnerHTML={{ __html: html }} />;
});
