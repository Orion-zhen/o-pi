import type { ComponentProps, ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./collapsible.tsx";

export function Disclosure({ summary, children, lazy, ...props }: ComponentProps<typeof Collapsible> & { summary: ReactNode; lazy?: boolean | undefined }) {
	return <Collapsible {...props}>
		<CollapsibleTrigger className="disclosure-trigger"><ChevronRight className="disclosure-chevron" aria-hidden="true" />{summary}</CollapsibleTrigger>
		<CollapsibleContent lazy={lazy}>{children}</CollapsibleContent>
	</Collapsible>;
}
