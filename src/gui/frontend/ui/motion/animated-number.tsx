import { useLayoutEffect } from "react";
import { animate, motion, useMotionValue, useTransform, type Transition } from "motion/react";

const integer = (value: number) => Math.round(value).toLocaleString("zh-CN");
const spring = { type: "spring", stiffness: 300, damping: 35 } as const;

export function AnimatedNumber({ value, format = integer, transition = spring }: {
	value: number;
	format?: (value: number) => string;
	transition?: Transition;
}) {
	const current = useMotionValue(value);
	const display = useTransform(current, format);
	useLayoutEffect(() => {
		const animation = animate(current, value, transition);
		return () => animation.stop();
	}, [current, value, transition]);
	return <span className="animated-number">
		<span className="animated-number-target">{format(value)}</span>
		<motion.span aria-hidden="true">{display}</motion.span>
	</span>;
}
