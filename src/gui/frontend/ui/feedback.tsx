import type { ReactNode } from "react";
import type { FeedbackTone } from "../../shared/protocol/events.ts";
import { AnimatePresence, useIsPresent } from "motion/react";
import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide";
import { MorphIcon } from "morphicons/react";
import { Fade, Reveal } from "./motion/animated.tsx";
import { Disclosure } from "./disclosure.tsx";
import { Button } from "./button.tsx";
import { Check, ClipboardX, Copy } from "lucide-react";
import { IconButton } from "./icon-button.tsx";
import { MarkdownText } from "./content/markdown.tsx";
import { useClipboard } from "./use-clipboard.ts";
import { useTextOverflow } from "./use-text-overflow.ts";
import "./feedback.css";

const icons = { info: Info, success: CircleCheck, warning: TriangleAlert, error: CircleAlert };

export function FeedbackIcon({ tone }: { tone: FeedbackTone }) {
	return <MorphIcon icon={icons[tone]} spring="smooth" size="1em" className="feedback-icon" />;
}

export function Feedback({ message, tone = "info", variant = "inline", compact = variant === "banner", children, id }: {
	message: string; tone?: FeedbackTone | undefined; variant?: "inline" | "banner"; compact?: boolean; children?: ReactNode; id?: string;
}) {
	const present = useIsPresent();
	const { ref, overflow } = useTextOverflow(message, compact);
	return <AnimatePresence propagate>{present && message && <Reveal className={`feedback feedback-${variant}`} data-tone={tone}>
		<div className="feedback-row">
			{(variant === "banner" || tone === "error" || tone === "warning") && <FeedbackIcon tone={tone} />}
			<Fade key={message} ref={ref} id={id} className="feedback-message" data-compact={compact} role={tone === "error" ? "alert" : "status"}>
				{message}
			</Fade>
			{children && <div className="feedback-actions">{children}</div>}
		</div>
		{overflow && <Disclosure key={message} summary="查看详情" className="feedback-details" lazy>
			<div className="feedback-detail-content"><FeedbackDetails message={message} /><FeedbackCopy text={message} /></div>
		</Disclosure>}
	</Reveal>}</AnimatePresence>;
}

export function FeedbackDetails({ message, detailsMarkdown }: { message: string; detailsMarkdown?: string | undefined }) {
	return detailsMarkdown === undefined ? <pre className="feedback-detail-body" tabIndex={0}>{message}</pre>
		: <div className="feedback-detail-body message" tabIndex={0}><MarkdownText text={detailsMarkdown} /></div>;
}

export function FeedbackCopy({ text, iconOnly = false }: { text: string; iconOnly?: boolean }) {
	const { status, copy } = useClipboard();
	const label = status === "copied" ? "已复制" : status === "error" ? "复制失败" : "复制原文";
	const onClick = () => void copy(text);
	return iconOnly ? <IconButton label={label} size="icon-xs" onClick={onClick}>
		{status === "copied" ? <Check /> : status === "error" ? <ClipboardX /> : <Copy />}
	</IconButton> : <Button variant="ghost" size="sm" onClick={onClick}>{label}</Button>;
}
