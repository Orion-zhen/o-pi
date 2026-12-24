import { useMemo, useState } from "react";
import { AnimatePresence } from "motion/react";
import { Check, ChevronDown, Search } from "lucide-react";
import type { ModelInfo } from "../../../../protocol/session-snapshot.ts";
import { Hint } from "@/ui/floating/tooltip.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { usePickerNavigation } from "@/ui/lists/use-picker-navigation.ts";
import { SearchInput } from "@/ui/controls/search-input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/floating/popover.tsx";
import { ListScroll } from "@/ui/lists/list-scroll.tsx";
import { Fade } from "@/ui/motion/animated.tsx";
import { fade, settle } from "@/ui/motion/transitions.ts";
import { modelKey, modelSearch } from "../../../../client/model-catalog.ts";
import { ModelTitle } from "./model-title.tsx";
import "./models.css";

export function ModelSelect({ label, models, value, disabled, change, emptyLabel }: {
	label: string; models: ModelInfo[]; value: string | null; disabled: boolean; change: (key: string | null) => void; emptyLabel: string;
}) {
	const [open, setOpen] = useState(false);
	const [filter, setFilter] = useState("");
	const navigation = usePickerNavigation(() => setOpen(false));
	const visible = useMemo(() => modelSearch(filter).catalog(models), [models, filter]);
	const selected = models.find((model) => modelKey(model) === value);
	const pick = (next: string | null) => { change(next); setOpen(false); };
	return (
		<Popover open={open} onOpenChange={(next) => { setOpen(next); setFilter(""); }}>
			<Hint content={value ?? undefined} disabled={open}><PopoverTrigger asChild>
				<Button ref={navigation.trigger} type="button" variant="outline" role="combobox" aria-expanded={open} aria-label={label}
					className="model-select bg-(--surface)" disabled={disabled}>
					<span className="model-select-value">
						<span className="model-select-name">{selected?.name ?? value ?? emptyLabel}</span>
						{selected && <small className="model-select-provider">· {selected.provider}</small>}
					</span>
					<ChevronDown />
				</Button>
			</PopoverTrigger></Hint>
			<PopoverContent className="settings-popover model-select-content" align="end" onKeyDown={navigation.onKeyDown}>
				<SearchInput ref={navigation.search} icon={Search} aria-label="搜索模型" placeholder="搜索模型" value={filter} onValueChange={setFilter} />
				<ListScroll>
					<div ref={navigation.list} role="listbox" aria-label="模型列表" className="model-select-list picker-options">
						<AnimatePresence initial={false}>
							{value !== null && <Fade layout="position" transition={{ ...fade.transition, layout: settle }} className="model-select-row">
								<Button type="button" role="option" tabIndex={-1} aria-selected={false} variant="ghost" onClick={() => pick(null)}>{emptyLabel}</Button>
							</Fade>}
							{visible.map((model) => {
								const key = modelKey(model);
								return <Fade key={key} layout="position" transition={{ ...fade.transition, layout: settle }} className="model-select-row">
									<Button type="button" role="option" tabIndex={-1} aria-selected={key === value} variant="ghost" onClick={() => pick(key)}>
										<span className="model-select-label"><ModelTitle model={model} /><small>{key}</small></span>
										{key === value && <Check />}
									</Button>
								</Fade>;
							})}
						</AnimatePresence>
					</div>
				</ListScroll>
				{visible.length === 0 && <p className="model-select-empty">{filter.trim() ? "无匹配模型" : "暂无可用模型"}</p>}
			</PopoverContent>
		</Popover>
	);
}
