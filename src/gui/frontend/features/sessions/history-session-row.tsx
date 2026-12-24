import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { useRowActionMenu } from "@/ui/lists/row-action-menu.tsx";
import { Fade } from "@/ui/motion/animated.tsx";
import { fade, listDepth, listDeparture } from "@/ui/motion/transitions.ts";
import { sessionListTiming, startupRow, type StartupLists } from "@/ui/motion/startup-entrance.tsx";
import { Pencil } from "lucide-react";
import { MessageSquare } from "lucide";
import { MorphIcon } from "morphicons/react";
import { FilledMessageSquare, FilledShield } from "@/ui/icons/icon-shapes.ts";
import type { GlobalAction } from "../../../../protocol/actions.ts";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { activityLabels, activityState, type SessionRow } from "./use-session-activity.ts";
import type { SessionSearchHit } from "../../../../protocol/session-search.ts";
import { SearchExcerptText } from "./search-excerpt.tsx";
import { Hint } from "@/ui/floating/tooltip.tsx";
import { modifierKey } from "@/ui/platform/input-mode.ts";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { ConfirmAction } from "@/ui/feedback/confirm-action.tsx";
import { SessionNameInput } from "./session-name-input.tsx";
import { SessionTitle } from "./session-title.tsx";
import { ActivityBorder } from "./activity-border.tsx";

const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });
export type SessionRowAction = Extract<GlobalAction, { action: "renameSession" | "autoTitleSession" | "deleteSession" }>;

export function HistorySessionRow({ item, entry, lists, openDisabled, actionsDisabled, error, run, open, animated, match }: {
	item: SessionRow; openDisabled: boolean; actionsDisabled: boolean; error: string; run: (action: SessionRowAction) => void;
	open: (item: SessionRow) => void; animated: boolean;
	entry: Pick<ComponentProps<"button">, "tabIndex" | "onFocus" | "onKeyDown">;
	lists: StartupLists | null; match: SessionSearchHit | undefined;
}) {
	const { path, title, modified, selected, activity } = item;
	const state = activityState(activity);
	const waiting = state === "waiting";
	const canDelete = state === "idle";
	const [editing, setEditing] = useState(false);
	const controlsDisabled = actionsDisabled || editing;
	const menu = useRowActionMenu(Boolean(path) && !controlsDisabled);
	const button = useRef<HTMLButtonElement>(null);
	const returnFocus = useRef(false);
	useLayoutEffect(() => {
		if (!returnFocus.current || editing || actionsDisabled) return;
		returnFocus.current = false;
		if (document.activeElement === document.body) button.current?.focus();
	}, [editing, actionsDisabled]);
	let controls;
	if (path) {
		const rename = () => setEditing(true);
		const autoTitle = () => run({ action: "autoTitleSession", path });
		const remove = () => run({ action: "deleteSession", path });
		controls = <div className="row-actions">
			<IconButton label={`重命名会话 ${title}`} tooltip={`重命名 · ${modifierKey()} 自动生成`} className="row-action-button" tabIndex={-1}
				disabled={controlsDisabled} onClick={event => event.ctrlKey || event.metaKey ? autoTitle() : rename()}><Pencil /></IconButton>
			{canDelete && <ConfirmAction tabIndex={-1} label={`删除会话 ${title}`} disabled={controlsDisabled} allowShortcut confirm={remove} />}
			{menu.render(`会话操作 ${title}`, [
				{ label: "重命名", run: rename }, { label: "自动生成标题", run: autoTitle },
				...(canDelete ? [{ label: "删除会话", confirm: "确认删除会话", run: remove }] : []),
			])}
		</div>;
	}
	const props = { className: "history-session-row overlay-list-row activity-frame", "data-current": selected, "data-editing": editing };
	const entrance = startupRow(lists, item.key, sessionListTiming);
	return <><Fade {...props} {...(entrance ?? { initial: animated ? fade.initial : false, animate: { ...fade.animate, ...listDepth.visible } })}
		variants={{ exit: (visible: ReadonlySet<string>) => visible.has(item.key) ? { opacity: 1, transition: { duration: 0 } } : listDeparture }}
		exit="exit">
		<ActivityBorder state={state} />
		{editing && path ? <SessionNameInput name={title} finish={(name, fromKeyboard) => {
			returnFocus.current = fromKeyboard;
			setEditing(false);
			if (name !== title) run({ action: "renameSession", path, name });
		}} /> : <Button {...entry} {...menu.trigger} ref={button} variant="ghost" className="history-session" aria-label={title}
			aria-current={selected ? "page" : undefined} data-unread={!!activity?.unread} aria-description={activityLabels[state]} disabled={openDisabled}
			onClick={() => open(item)}>
			<MorphIcon icon={waiting ? FilledShield : selected ? FilledMessageSquare : MessageSquare} spring="smooth" size="1em"
				className={waiting ? "approval-marker" : undefined} {...(waiting ? { label: activityLabels.waiting } : {})} /><span className="history-session-label"><span className="history-session-title">
				{match?.source === "title" ? <SearchExcerptText value={match.excerpt} /> : <SessionTitle title={title} state={activity?.titleGeneration} />}
			</span>{match && match.source !== "title" && <span className="history-session-excerpt">
				<SearchExcerptText value={match.excerpt} label={`${match.source === "user" ? "用户" : "助手"}: `} />
			</span>}</span>
			{modified && <Hint content={new Date(modified).toLocaleString("zh-CN")}>
				<time dateTime={modified}>{dateFormat.format(new Date(modified))}</time>
			</Hint>}
		</Button>}
		{controls}
	</Fade><Feedback compact message={error} tone="error" /></>;
}
