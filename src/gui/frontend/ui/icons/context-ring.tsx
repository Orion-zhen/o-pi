import { AnimatePresence, motion } from "motion/react";
import { fade } from "../motion/transitions.ts";

export function ContextRing({ percent, className }: { percent: number | null | undefined; className: string }) {
	return <svg className={className} viewBox="0 0 24 24" fill="none" strokeWidth="2" aria-hidden="true">
		<circle cx="12" cy="12" r="9" stroke="var(--meter-track)" />
		<AnimatePresence initial={false}>
			{percent != null && <motion.g key="usage" {...fade}>
				<circle cx="12" cy="12" r="9" stroke="currentColor" pathLength="100"
					strokeDasharray={`${Math.min(100, Math.max(0, percent))} 100`} transform="rotate(-90 12 12)" />
			</motion.g>}
			{percent != null && percent > 100 && <motion.g key="overflow" {...fade}>
				<circle cx="12" cy="12" r="9" stroke="var(--destructive)" pathLength="100"
					strokeDasharray={`${Math.min(100, percent - 100)} 100`} transform="rotate(-90 12 12)" />
			</motion.g>}
		</AnimatePresence>
	</svg>;
}
