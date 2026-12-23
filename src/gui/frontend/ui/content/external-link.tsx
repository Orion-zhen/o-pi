import type { ReactNode } from "react";
import { externalLink } from "@/connection/external.ts";
import { safeLink } from "./format.ts";
import { Hint } from "../tooltip.tsx";

export function ExternalLink({ href, children, className, fallback = children }: { href: string; children: ReactNode; className?: string; fallback?: ReactNode }) {
	if (!safeLink(href)) return <span className={className}>{fallback}</span>;
	return <Hint content={href}><a {...externalLink(href)} className={className}>{children}</a></Hint>;
}
