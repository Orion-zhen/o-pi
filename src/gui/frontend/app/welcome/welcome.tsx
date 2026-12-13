import { ArrowUpRight, CodeXml, FolderSearch, Terminal } from "lucide-react";
import { motion } from "motion/react";
import { welcomeStarterTransition } from "./welcome-timing.ts";
import type { ClientPanel } from "../../../../protocol/panels.ts";
import type { SessionSnapshot } from "../../../../protocol/session-snapshot.ts";
import type { useEditor } from "../use-editor.ts";
import { Button } from "@/ui/button.tsx";
import { modelSetup } from "@/features/models/model-setup.ts";
import { Spotlight } from "@/ui/motion/spotlight.tsx";

const starters = [
	{ Icon: motion.create(FolderSearch), animation: { x: [0, -2, 1, 0] }, title: "了解项目", text: "梳理这个项目的结构，介绍主要模块和运行方式。" },
	{ Icon: motion.create(CodeXml), animation: { scale: [1, 0.92, 1] }, title: "审查代码", text: "审查当前工作区的代码变更，指出潜在问题和改进建议。" },
	{ Icon: motion.create(Terminal), animation: { opacity: [1, 0.35, 1] }, title: "开始构建", text: "我想实现一个新功能，请先了解项目并和我讨论实现方案。" },
];

export function Welcome({ snapshot, editor, canSubmit, setPanel }: {
	snapshot: SessionSnapshot; editor: Pick<ReturnType<typeof useEditor>, "input" | "setDraft">;
	canSubmit: boolean; setPanel: (panel: ClientPanel) => void;
}) {
	const setup = modelSetup(snapshot);
	return <>
		<h1>{setup?.title ?? "今天，想构建什么？"}</h1>
		{setup ? <Button data-focus-entry className="mt-6" disabled={!canSubmit} onClick={() => setPanel({ kind: setup.kind })}>
			{setup.action}
		</Button> : <div className="starter-grid">
			{starters.map(({ Icon, animation, title, text }) => <Button key={title} data-focus-entry variant="outline" className="starter" asChild>
				<motion.button initial="idle" animate="idle" whileHover="active" whileFocus="active"
					onClick={() => { editor.setDraft(text); editor.input.current?.focus(); }}>
					<Icon variants={{ idle: { x: 0, scale: 1, opacity: 1 }, active: animation }} transition={welcomeStarterTransition} />
					<span>{title}</span><Spotlight /><ArrowUpRight />
				</motion.button>
			</Button>)}
		</div>}
	</>;
}
