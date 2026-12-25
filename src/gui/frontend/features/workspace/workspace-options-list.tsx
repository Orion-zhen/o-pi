import { useMemo } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Home } from "lucide-react";
import { Check } from "lucide";
import { MorphIcon } from "morphicons/react";
import { connections } from "../../../../harness/workspace/remote/connections/registry.ts";
import { remoteLocation } from "../../../../harness/workspace/remote/connections/target.ts";
import type { WorkspaceInfo } from "../../../../protocol/session-snapshot.ts";
import { activityLabels, workspaceActivities, type SessionReadState } from "@/features/sessions/use-session-activity.ts";
import { Button } from "@/ui/controls/button.tsx";
import { ConfirmAction } from "@/ui/feedback/confirm-action.tsx";
import { FilledShield, StatusDot } from "@/ui/icons/icon-shapes.ts";
import { ListScroll } from "@/ui/lists/list-scroll.tsx";
import { Fade, InlineFade, Reveal } from "@/ui/motion/animated.tsx";
import { fade, listDepth, listDeparture } from "@/ui/motion/transitions.ts";
import { Hint } from "@/ui/floating/tooltip.tsx";
import { androidRequest } from "../../../shared/protocol/android.ts";

export function WorkspaceOptionsList({ cwd, workspaces, activity, rootLabel, filter, remote, restore, disabled, select, remove }: {
	cwd: string; workspaces: WorkspaceInfo[]; activity: SessionReadState[]; rootLabel: string | undefined;
	filter: string; remote: boolean; restore: boolean; disabled: boolean;
	select(path: string): void; remove(path: string): void;
}) {
	const android = window.opiAndroid;
	const states = useMemo(() => workspaceActivities(activity), [activity]);
	const options = useMemo(() => workspaces.map(workspace => {
		const target = remoteLocation(workspace.path);
		return { ...workspace, target: target && { ...target, label: connections[target.protocol].label } };
	}), [workspaces]);
	const query = filter.toLocaleLowerCase();
	const visible = options.filter(({ target, path }) => !!target === remote && path.toLocaleLowerCase().includes(query));
	const groups = Map.groupBy(visible, ({ target }) => target ? `${target.label} ${target.authority}` : "本机");
	return <ListScroll><div role="listbox" aria-label="工作区列表" className="workspace-list" data-remote={remote}>
		<AnimatePresence initial={false}>{[...groups].map(([key, entries]) => <Reveal key={key} role="group" aria-label={key}>
			{entries[0]?.target && <div className="workspace-host"><bdi>{entries[0].target.authority}</bdi><span>{entries[0].target.label}</span></div>}
			<AnimatePresence initial={false}>{entries.map(({ path, exists, home, target, inUse }) => {
				const state = states.get(path) ?? "idle";
				const status = activityLabels[state];
				return <motion.div key={path} initial={{ height: 0, paddingBottom: 0 }} animate={{ height: "auto", paddingBottom: "var(--space-1)" }}
					exit={{ height: 0, paddingBottom: 0 }} transition={listDepth.transition} style={{ minWidth: 0, overflow: "clip" }}>
					<Fade animate={{ ...fade.animate, ...listDepth.visible }} exit={listDeparture} className="workspace-option-row overlay-list-row">
						<Hint content={path}><Button role="option" aria-label={path} aria-selected={path === cwd} variant="ghost"
							onContextMenu={android && !restore && !target && exists !== false ? event => {
								event.preventDefault();
								androidRequest(android, { kind: "pin", path });
							} : undefined}
							disabled={disabled || restore && exists === false} aria-description={status} onClick={() => select(path)}>
							<span className="workspace-option-label"><bdi dir="ltr" className="workspace-option-path">{home
								? <><span className="workspace-option-home"><Home aria-hidden="true" />{rootLabel ?? home.username}</span>{home.suffix}</>
								: target?.path ?? path}</bdi>{exists === false && <small>目录不存在</small>}</span>
							<AnimatePresence initial={false}>{(path === cwd || state !== "idle") && <InlineFade className="workspace-marker"><MorphIcon icon={path === cwd ? Check : state === "waiting" ? FilledShield : StatusDot}
								spring="smooth" size="1em" data-activity={state} {...(path === cwd || !status ? {} : { label: status })}
								className={path === cwd ? undefined : state === "waiting" ? "approval-marker" : "workspace-option-status"} /></InlineFade>}</AnimatePresence>
						</Button></Hint>
						{!restore && !inUse && path !== cwd && state === "idle" && <div className="row-actions">
							<ConfirmAction label={`移除工作区 ${path}`} tooltip="删除全部会话" disabled={disabled} confirm={() => remove(path)} />
						</div>}
					</Fade>
				</motion.div>;
			})}</AnimatePresence>
		</Reveal>)}</AnimatePresence>
	</div></ListScroll>;
}
