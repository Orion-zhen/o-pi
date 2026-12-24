import { useState } from "react";
import { ChevronsUpDown, Shield } from "lucide-react";
import { FolderNetwork, FolderOpen } from "lucide";
import { MorphIcon } from "morphicons/react";
import { AnimatePresence } from "motion/react";
import { Crossfade, InlineFade } from "@/ui/motion/animated.tsx";
import { FilledShield } from "@/ui/icons/icon-shapes.ts";
import { Button } from "@/ui/controls/button.tsx";
import { PopoverTrigger } from "@/ui/floating/popover.tsx";
import { Hint } from "@/ui/floating/tooltip.tsx";
import { type ActivityState } from "@/features/sessions/use-session-activity.ts";
import { ActivityBorder } from "@/features/sessions/activity-border.tsx";
import { workspaceLabel } from "@/ui/content/format.ts";
import { isRemoteLocation } from "../../../../harness/workspace/remote/connections/target.ts";
import { WorkspaceSelection, type WorkspaceSelectionMode, type WorkspaceSelectionView } from "./workspace-selection.tsx";

export function WorkspacePicker({ gui, close, compact = false }: { gui: WorkspaceSelectionView; close: () => void; compact?: boolean }) {
	const [mode, setMode] = useState<WorkspaceSelectionMode>("closed");
	const cwd = gui.cwd;
	const remote = isRemoteLocation(cwd);
	const label = (cwd && cwd === gui.workspaceRoot && gui.directoryPicker?.rootLabel) || workspaceLabel(cwd) || "选择工作区";
	const elsewhere = gui.activity.filter((item) => item.cwd !== cwd);
	const elsewhereWaiting = elsewhere.some((item) => item.state === "waiting");
	const approvalIcon = compact && elsewhereWaiting;
	const state: ActivityState = elsewhereWaiting ? "waiting"
		: elsewhere.some((item) => item.unread) ? "unread"
		: elsewhere.some((item) => item.state === "running" || item.state === "loading") ? "running" : "idle";
	const status = state === "waiting" ? "有会话等待审批" : state === "unread" ? "有未读结果" : "其他工作区有会话运行中";
	return <WorkspaceSelection gui={gui} mode={mode} onModeChange={setMode} purpose="navigate" select={async (directory) => {
		if (directory !== cwd || remote) await gui.globalSend({ action: "workspace", path: directory });
		close();
	}}>{(disabled) => <Hint content={cwd} disabled={mode === "list"}><PopoverTrigger asChild><Button variant="outline" role="combobox" aria-label="工作区" aria-expanded={mode === "list"}
		className="workspace-select activity-frame" aria-description={state === "idle" ? cwd : `${cwd}\n${status}`} disabled={disabled}>
		<ActivityBorder state={state} />
		<MorphIcon icon={approvalIcon ? FilledShield : remote ? FolderNetwork : FolderOpen} spring="smooth" size="1em"
			className={approvalIcon ? "approval-marker" : undefined} {...(approvalIcon ? { label: "其他工作区等待审批" } : {})} />
		{!compact && <Crossfade value={label} />}
		<AnimatePresence initial={false}>{!compact && elsewhereWaiting && <InlineFade className="workspace-marker approval-marker">
			<Shield fill="currentColor" role="img" aria-label="其他工作区等待审批" />
		</InlineFade>}</AnimatePresence>
		{!compact && <ChevronsUpDown />}
	</Button></PopoverTrigger></Hint>}</WorkspaceSelection>;
}
