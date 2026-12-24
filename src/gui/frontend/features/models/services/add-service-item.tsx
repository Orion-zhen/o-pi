import { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { dismiss, feedback } from "@/ui/motion/transitions.ts";
import { Plus } from "lucide-react";
import { Input } from "@/ui/controls/input.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { Reveal } from "@/ui/motion/animated.tsx";

interface AddProps {
	prepare: (id: string) => (() => string) | undefined;
	suggestions?: string[];
	disabled: boolean;
}

export function useServiceList(kind: "服务" | "模型", props: AddProps) {
	const [adding, setAdding] = useState(false);
	const [expanded, setExpanded] = useState<string>();
	const trigger = useRef<HTMLButtonElement>(null);
	const close = () => setAdding(false);
	const cancel = () => { close(); trigger.current?.focus(); };
	const added = (key: string) => {
		setExpanded(key);
		close();
	};
	return {
		adding, close, expand: setExpanded,
		entry: (id: string) => ({ open: expanded === id, setOpen: (open: boolean) => setExpanded(open ? id : undefined) }),
		button: <Button ref={trigger} variant={kind === "模型" ? "ghost" : "outline"} size="sm" disabled={props.disabled}
			aria-expanded={adding} onClick={() => setAdding(!adding)}><Plus />添加{kind}</Button>,
		form: <AnimatePresence initial={false}>{adding && <Reveal key="add">
			<AddServiceItem {...props} label={`${kind} ID`} cancel={cancel} added={added} />
		</Reveal>}</AnimatePresence>,
	};
}

function AddServiceItem({ label, prepare, suggestions, disabled, added, cancel }: AddProps & {
	label: string; added: (key: string) => void; cancel: () => void;
}) {
	const [draft, setDraft] = useState("");
	const [open, setOpen] = useState(false);
	const [active, setActive] = useState<string>();
	const listId = useId();
	const input = useRef<HTMLInputElement>(null);
	const form = useRef<HTMLFormElement>(null);
	const present = useIsPresent();
	const id = suggestions?.includes(draft) ? draft : draft.trim();
	const add = prepare(id);
	const duplicate = !add;
	const matches = (suggestions ?? []).filter((value) => value.toLowerCase().includes(id.toLowerCase()));
	const expanded = open && !disabled && matches.length > 0;
	const activeIndex = matches.findIndex((value) => value === active);
	const optionId = expanded && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined;
	const close = () => { setOpen(false); setActive(undefined); };
	const select = (value: string) => { setDraft(value); close(); };
	useEffect(() => {
		if (present) input.current?.focus();
		else select("");
	}, [present]);
	useEffect(() => {
		if (optionId) document.getElementById(optionId)?.scrollIntoView({ block: "nearest" });
	}, [optionId]);
	useEffect(() => {
		if (!present) return;
		const dismiss = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.isComposing || !form.current || !event.composedPath().includes(form.current)) return;
			event.preventDefault(); event.stopPropagation();
			if (expanded) close();
			else cancel();
		};
		window.addEventListener("keydown", dismiss, true);
		return () => window.removeEventListener("keydown", dismiss, true);
	}, [expanded, present, cancel]);
	return <form ref={form} className="service-add" onSubmit={(event) => { event.preventDefault(); if (id && add && !disabled) added(add()); }}>
		<Input ref={input} aria-label={label} placeholder={suggestions ? `输入或选择${label}` : label} value={draft} disabled={disabled}
			role={suggestions ? "combobox" : undefined} aria-autocomplete={suggestions ? "list" : undefined}
			aria-expanded={suggestions ? expanded : undefined} aria-controls={expanded ? listId : undefined}
			aria-activedescendant={optionId} aria-invalid={duplicate} autoComplete="off" spellCheck={false}
			onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={close}
			onChange={(event) => { setDraft(event.target.value); setOpen(true); setActive(undefined); }}
			onKeyDown={(event) => {
				if (event.nativeEvent.isComposing) { if (event.key === "Enter") event.preventDefault(); return; }
				if (event.key === "Enter" && expanded && activeIndex >= 0 && active !== undefined) {
					event.preventDefault(); select(active);
				} else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && matches.length > 0) {
					event.preventDefault(); setOpen(true);
					const index = expanded ? activeIndex : -1;
					const next = index < 0 ? (event.key === "ArrowDown" ? 0 : matches.length - 1)
						: (index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
					setActive(matches[next]);
				}
			}} />
		<div className="settings-action-buttons"><Button size="sm" type="submit" disabled={disabled || !id || duplicate}><Plus />添加</Button><Button size="sm" variant="ghost" type="button" onClick={cancel}>取消</Button></div>
		<Feedback message={duplicate ? `${label}已存在` : ""} tone="error" />
		<AnimatePresence>{expanded && <CandidateList key="candidates" id={listId} label={label} matches={matches} active={active} select={select} />}</AnimatePresence>
	</form>;
}

function CandidateList({ id, label, matches, active, select }: {
	id: string; label: string; matches: string[]; active: string | undefined; select: (value: string) => void;
}) {
	const present = useIsPresent();
	return <motion.div id={id} className="service-add-options" role="listbox" aria-label={`${label}候选`}
		data-state={present ? "open" : "closed"} inert={!present} aria-hidden={!present}
		initial={{ opacity: 0, y: 4, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }}
		exit={{ opacity: 0, y: 4, scale: 0.98, transition: dismiss }} transition={feedback}>
		{matches.map((value, index) => <button key={value} id={`${id}-${index}`} type="button" role="option" tabIndex={-1}
			aria-selected={value === active} onMouseDown={(event) => event.preventDefault()} onClick={() => select(value)}>{value}</button>)}
	</motion.div>;
}
