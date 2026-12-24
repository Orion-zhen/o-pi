import { useId, useRef, useState } from "react";
import { Plus, Search, X } from "lucide-react";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { SearchInput } from "@/ui/controls/search-input.tsx";
import { fontFamily } from "./use-preferences.ts";

export function FontInput({ kind, label, fonts, selected, disabled, initial = "", commit, cancel }: {
	kind: "ui" | "code"; label: string; fonts: string[] | undefined; selected: string[]; disabled: boolean; initial?: string;
	commit: (font: string) => void; cancel?: () => void;
}) {
	const [draft, setDraft] = useState(initial);
	const [expanded, setExpanded] = useState(false);
	const [active, setActive] = useState(-1);
	const input = useRef<HTMLInputElement>(null);
	const id = useId();
	const name = draft.trim();
	const query = name.toLowerCase();
	const chosen = new Set(selected.map(font => font.toLowerCase()));
	const alreadySelected = (font: string) => chosen.has(font.toLowerCase());
	const matches = (fonts ?? []).filter((font) => font.toLowerCase().includes(query));
	const options = matches.map((font) => ({ font, custom: false }));
	if (name && !matches.some((font) => font.toLowerCase() === query)) options.push({ font: name, custom: true });
	const listOpen = expanded && options.length > 0;
	const blocked = (font: string) => disabled || !font || alreadySelected(font);
	const close = () => { setExpanded(false); setActive(-1); };
	const save = (font: string) => {
		if (blocked(font)) return;
		commit(font);
		setDraft("");
		close();
		input.current?.focus();
	};
	return <div className="font-input">
		<div className="font-input-controls">
			<SearchInput icon={Search} ref={input} autoFocus role="combobox" data-font-escape={expanded || Boolean(draft) || Boolean(cancel)} aria-label={`${cancel ? "修改" : "添加"}${label}`}
				aria-autocomplete="list" aria-expanded={listOpen} aria-controls={listOpen ? id : undefined}
				aria-activedescendant={listOpen && active >= 0 ? `${id}-${active}` : undefined}
				placeholder="输入或搜索字体名称…" value={draft} readOnly={disabled} aria-disabled={disabled} maxLength={256} spellCheck={false}
				onFocus={() => setExpanded(true)} onBlur={close}
				onValueChange={(value) => { setDraft(value); setExpanded(true); setActive(-1); }}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing || disabled) return;
					if (event.key === "Escape") {
						if (!expanded && !draft && !cancel) return;
						event.preventDefault(); event.stopPropagation();
						if (expanded) close();
						else if (cancel) cancel();
						else setDraft("");
					} else if (event.key === "Enter") {
						event.preventDefault();
						save((listOpen ? options[active]?.font : undefined) ?? name);
					} else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
						event.preventDefault(); setExpanded(true);
						const available = options.flatMap((option, index) => alreadySelected(option.font) ? [] : [index]);
						const position = available.indexOf(active);
						const next = available[position < 0 ? (event.key === "ArrowDown" ? 0 : available.length - 1)
							: (position + (event.key === "ArrowDown" ? 1 : -1) + available.length) % available.length];
						if (next !== undefined) {
							setActive(next);
							document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
						}
					}
				}} />
			{cancel ? <Button size="sm" disabled={blocked(name)} onClick={() => save(name)}>保存</Button>
				: <IconButton size="icon-sm" label="添加" disabled={blocked(name)} onClick={() => save(name)}><Plus /></IconButton>}
			{cancel && <IconButton size="icon-sm" label="取消修改字体" disabled={disabled} onClick={cancel}><X /></IconButton>}
		</div>
		{listOpen && <div id={id} className="font-list" role="listbox" aria-label="字体补全">
			{options.map(({ font, custom }, index) => <button key={font} id={`${id}-${index}`} type="button" role="option" tabIndex={-1}
				aria-selected={active === index} disabled={disabled || alreadySelected(font)}
				onMouseDown={(event) => event.preventDefault()} onClick={() => save(font)}>
				<span style={custom ? undefined : { fontFamily: fontFamily([font], kind) }}>{custom ? `使用自定义字体名 “${font}”` : font}</span>
				{(!custom || alreadySelected(font)) && <small>{alreadySelected(font) ? "已添加" : "本机"}</small>}
			</button>)}
		</div>}
	</div>;
}
