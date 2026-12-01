import { useMemo } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Home } from "lucide-react";
import { Check } from "lucide";
import { MorphIcon } from "morphicons/react";
import { remoteLocation } from "../../../../harness/remote-workspaces/connections/target.ts";
import type { GuiWorkspaceInfo } from "../../../shared/protocol/state.ts";
import { workspaceActivities, type SessionActivity } from "@/features/sessions/use-session-activity.ts";
import { Button } from "@/ui/button.tsx";
import { ConfirmAction } from "@/ui/confirm-action.tsx";
import { FilledShield, StatusDot } from "@/ui/icon-shapes.ts";
import { ListScroll } from "@/ui/list-scroll.tsx";
import { Fade, Reveal } from "@/ui/motion/animated.tsx";
import { fade, listDepth, listDeparture } from "@/ui/motion/transitions.ts";
import { Hint } from "@/ui/tooltip.tsx";

export function WorkspaceOptionsList({ cwd, workspaceRoot, workspaces, activity, filter, remote, restore, disabled, select, remove }: {
	cwd: string; workspaceRoot: string; workspaces: GuiWorkspaceInfo[]; activity: SessionActivity[];
	filter: string; remote: boolean; restore: boolean; disabled: boolean;
	select(path: string): void; remove(path: string): void;
}) {
	const states = useMemo(() => workspaceActivities(activity), [activity]);
	const groups = new Map<string, GuiWorkspaceInfo[]>();
	const query = filter.toLocaleLowerCase();
	for (const workspace of workspaces) {
		const target = remoteLocation(workspace.path);
		if (!!target !== remote || !workspace.path.toLocaleLowerCase().includes(query)) continue;
		const host = target?.authority ?? "";
		const group = groups.get(host);
		if (group) group.push(workspace); else groups.set(host, [workspace]);
	}
	return <ListScroll><div role="listbox" aria-label="工作区列表" className="workspace-list">
		<AnimatePresence initial={false}>{[...groups].map(([host, entries]) => <Reveal key={host} role="group" aria-label={host || "本机"}>
			{host && <div className="workspace-host">{host}</div>}
			<AnimatePresence initial={false}>{entries.map(({ path, exists, home }) => {
				const state = states.get(path) ?? "idle";
				const status = state === "running" ? "运行中" : state === "waiting" ? "等待审批" : "有未读结果";
				return <motion.div key={path} initial={{ height: 0, paddingBottom: 0 }} animate={{ height: "auto", paddingBottom: "var(--space-1)" }}
					exit={{ height: 0, paddingBottom: 0 }} transition={listDepth.transition} style={{ minWidth: 0, overflow: "clip" }}>
					<Fade animate={{ ...fade.animate, ...listDepth.visible }} exit={listDeparture} className="workspace-option-row overlay-list-row">
						<Hint content={path}><Button role="option" aria-label={path} aria-selected={path === cwd} variant="ghost"
							disabled={disabled || restore && exists === false} aria-description={state === "idle" ? undefined : status} onClick={() => select(path)}>
							<span className="workspace-option-label"><span className="workspace-option-path"><bdi dir="ltr">{home
								? <><span className="workspace-option-home"><Home aria-hidden="true" />{home.username}</span>{home.suffix}</>
								: remoteLocation(path)?.path ?? path}</bdi></span>{exists === false && <small>目录不存在</small>}</span>
							{(path === cwd || state !== "idle") && <MorphIcon icon={path === cwd ? Check : state === "waiting" ? FilledShield : StatusDot}
								spring="smooth" size="1em" data-activity={state} {...(path === cwd ? {} : { label: status })}
								className={path === cwd ? undefined : state === "waiting" ? "approval-marker" : "workspace-option-status"} />}
						</Button></Hint>
						{!restore && path !== workspaceRoot && path !== cwd && state === "idle" && <div className="row-actions">
							<ConfirmAction label={`移除工作区 ${path}`} tooltip="删除全部会话" disabled={disabled} confirm={() => remove(path)} />
						</div>}
					</Fade>
				</motion.div>;
			})}</AnimatePresence>
		</Reveal>)}</AnimatePresence>
	</div></ListScroll>;
}
