import { AtSign } from "lucide-react";
import { motion, useAnimationControls } from "motion/react";
import { IconButton } from "@/ui/icon-button.tsx";
import { feedback } from "@/ui/motion/transitions.ts";

export function ReferenceFileButton({ path, referenceFile, placement, disabled = false }: {
	path: string; referenceFile: (path: string) => boolean; placement: "row" | "preview"; disabled?: boolean;
}) {
	const animation = useAnimationControls();
	const row = placement === "row";
	return <IconButton label={row ? `引用路径 ${path}` : "引用文件"} tooltip={row ? "引用路径" : "引用文件"}
		tabIndex={row ? -1 : undefined} className={row ? "row-action-button" : undefined} size={row ? "icon" : "icon-sm"} disabled={disabled}
		onClick={() => {
			if (referenceFile(path)) void animation.start({ x: [0, row ? 4 : -4, 0], y: [0, 3, 0], opacity: [1, 0.55, 1], transition: feedback });
		}}>
		<motion.span className="inline-flex" animate={animation}><AtSign className={row ? "size-[1.25em]" : undefined} /></motion.span>
	</IconButton>;
}
