import type { ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent, type HTMLMotionProps } from "motion/react";
import { fade, reveal, settle } from "./transitions.ts";

export function Fade(props: HTMLMotionProps<"div">) {
	const present = useIsPresent();
	return <motion.div {...fade} {...props} inert={!present || props.inert} aria-hidden={present ? props["aria-hidden"] : true} />;
}

export function InlineFade(props: HTMLMotionProps<"span">) {
	const present = useIsPresent();
	return <motion.span {...fade} {...props} inert={!present || props.inert} aria-hidden={present ? props["aria-hidden"] : true} />;
}

export function Crossfade({ value, children = value }: { value: string; children?: ReactNode }) {
	return <motion.span className="crossfade" layout="size" layoutDependency={value} transition={settle}>
		<AnimatePresence initial={false} mode="popLayout">
			<InlineFade key={value} className="crossfade-content">{children}</InlineFade>
		</AnimatePresence>
	</motion.span>;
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
