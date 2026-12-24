import type { ReactNode } from "react";
import { externalLink } from "../platform/external.ts";
import { safeLink } from "./format.ts";
import { Hint } from "../floating/tooltip.tsx";

export function ExternalLink({ href, children, className, fallback = children }: { href: string; children: ReactNode; className?: string; fallback?: ReactNode }) {
	if (!safeLink(href)) return <span className={className}>{fallback}</span>;
	return <Hint content={href}><a {...externalLink(href)} className={className}>{children}</a></Hint>;
}
