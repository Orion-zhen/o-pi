import type { ComponentProps, ReactNode } from "react";
import { useReplyAnimation } from "./use-reply-animation.ts";

export function ReplyStatusLabel({ active, children }: { active: boolean; children: ReactNode }) {
	const Label = active ? ActiveLabel : "span";
	return <Label className="reply-status-label" data-active={active}>{children}</Label>;
}

function ActiveLabel(props: ComponentProps<"span">) {
	const { ref } = useReplyAnimation<HTMLSpanElement>();
	return <span {...props} ref={ref} />;
}
