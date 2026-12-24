import type { ComponentProps, ReactNode } from "react";
import { useReplyAnimation } from "./use-reply-animation.ts";

export function ReplyStatusLabel({ active, className = "", children }: { active: boolean; className?: string; children: ReactNode }) {
	const Label = active ? ActiveLabel : "span";
	return <Label className={`reply-status-label ${className}`} data-active={active}>{children}</Label>;
}

function ActiveLabel(props: ComponentProps<"span">) {
	const { ref } = useReplyAnimation<HTMLSpanElement>();
	return <span {...props} ref={ref} />;
}
