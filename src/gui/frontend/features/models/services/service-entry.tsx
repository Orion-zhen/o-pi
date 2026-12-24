import type { ReactNode } from "react";
import { SettingsExpandButton } from "@/forms/settings-controls.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/layout/collapsible.tsx";
import { Reveal } from "@/ui/motion/animated.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";

export interface EntryState {
	open: boolean;
	setOpen: (open: boolean) => void;
}

export function ServiceEntry({ id, kind, open, setOpen, summary, status, collapsedError, actions, children }: EntryState & {
	id: string; kind: "模型" | "服务"; summary: ReactNode; status?: ReactNode; collapsedError?: string; actions: ReactNode; children: ReactNode;
}) {
	const model = kind === "模型";
	return <Reveal {...(model && { layout: "position" })}><Collapsible open={open} onOpenChange={setOpen} asChild>
		<article className={model ? "service-model" : "model-service"} aria-label={`${model ? "模型" : "模型服务"} ${id}`}>
			<div className="service-item-heading">
				<CollapsibleTrigger className="service-summary" aria-label={`编辑${kind} ${id}`}>{summary}</CollapsibleTrigger>
				{status}
				<div className="service-item-actions">
					{actions}
					<SettingsExpandButton open={open} kind={kind} label={id} />
				</div>
			</div>
			{!open && collapsedError && <Feedback message={collapsedError} tone="error" />}
			<CollapsibleContent lazy>{children}</CollapsibleContent>
		</article>
	</Collapsible></Reveal>;
}
