import type { ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent, type HTMLMotionProps } from "motion/react";
import { dismiss, fade, reveal, settle } from "./transitions.ts";
import { useTextWidth } from "./use-text-width.ts";

export function Fade(props: HTMLMotionProps<"div">) {
	const present = useIsPresent();
	return <motion.div {...fade} {...props} inert={!present || props.inert} aria-hidden={present ? props["aria-hidden"] : true} />;
}

export function InlineFade(props: HTMLMotionProps<"span">) {
	const present = useIsPresent();
	return <motion.span {...fade} {...props} inert={!present || props.inert} aria-hidden={present ? props["aria-hidden"] : true} />;
}

export function Crossfade({ value, children = value, animateWidth }: { value: string; children?: ReactNode; animateWidth?: boolean }) {
	const { text, width } = useTextWidth();
	const label = <span className="crossfade" ref={animateWidth ? text : undefined}>
		<AnimatePresence initial={false} mode={animateWidth ? "popLayout" : "sync"}>
			<InlineFade key={value} className="crossfade-content" exit={{ opacity: 0, transition: dismiss }}>{children}</InlineFade>
		</AnimatePresence>
	</span>;
	return animateWidth ? <span className="crossfade-width" style={{ width }}>{label}</span> : label;
}

export function ListItem(props: HTMLMotionProps<"li">) {
	const present = useIsPresent();
	return <motion.li {...fade} layout="position" transition={{ ...fade.transition, layout: settle }} inert={!present} aria-hidden={!present} {...props} />;
}

export function Reveal({ children, style, ...props }: HTMLMotionProps<"div">) {
	const present = useIsPresent();
	return <motion.div {...reveal} inert={!present} aria-hidden={!present}
		style={{ ...style, overflow: "clip" }} {...props}>{children}</motion.div>;
}
