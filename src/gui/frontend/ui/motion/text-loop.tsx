import { useState } from "react";
import { motion } from "motion/react";
import { feedback } from "./transitions.ts";

export function TextLoop({ activeIndex, children }: { activeIndex: number; children: string }) {
	const [selection, setSelection] = useState({ index: activeIndex, value: children, previous: "", reverse: false });
	if (selection.value !== children) {
		setSelection({ index: activeIndex, value: children, previous: selection.value, reverse: activeIndex < selection.index });
	} else if (selection.index !== activeIndex) {
		setSelection({ ...selection, index: activeIndex });
	}
	const { previous, reverse } = selection;
	// 外层裁切并过渡尺寸，中层抵消缩放，新旧文字沿同一条轨道滚动。
	return <motion.span className="text-loop" layout layoutDependency={children} transition={feedback}>
		<motion.span layout="position" layoutDependency={children} transition={feedback}>
			<motion.span key={children} className="text-loop-track" transition={feedback}
				initial={previous ? { y: reverse ? "-100%" : "100%" } : false} animate={{ y: "0%" }}
				onAnimationComplete={() => setSelection(current => ({ ...current, previous: "" }))}>
				{previous && <span aria-hidden="true" style={reverse ? { top: "100%" } : { bottom: "100%" }}>{previous}</span>}
				{children}
			</motion.span>
		</motion.span>
	</motion.span>;
}
