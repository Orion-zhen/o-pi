import { useMemo, useState } from "react";
import { AnimatePresence } from "motion/react";
import { Check, ChevronDown, Search } from "lucide-react";
import type { ModelInfo } from "../../../../harness/runtime/presentation/protocol/state.ts";
import { Hint } from "@/ui/tooltip.tsx";
import { Button } from "@/ui/button.tsx";
import { usePickerNavigation } from "@/ui/use-picker-navigation.ts";
import { SearchInput } from "@/ui/search-input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover.tsx";
import { ListScroll } from "@/ui/list-scroll.tsx";
import { Fade } from "@/ui/motion/animated.tsx";
import { fade, settle } from "@/ui/motion/transitions.ts";
import { modelKey, modelSearch } from "../../../../harness/runtime/presentation/model-catalog.ts";
import { ModelTitle } from "./model-title.tsx";
import "./models.css";

export function ModelSelect({ label, models, value, disabled, change }: {
	label: string; models: ModelInfo[]; value: string | null; disabled: boolean; change: (model: ModelInfo | null) => void;
}) {
	const emptyLabel = "使用当前模型";
	const [open, setOpen] = useState(false);
	const [filter, setFilter] = useState("");
	const navigation = usePickerNavigation(() => setOpen(false));
	const visible = useMemo(() => modelSearch(filter).catalog(models), [models, filter]);
	const selected = models.find((model) => modelKey(model) === value);
	const pick = (next: ModelInfo | null) => { change(next); setOpen(false); };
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
							{visible.map((model) => <Fade key={modelKey(model)} layout="position" transition={{ ...fade.transition, layout: settle }} className="model-select-row">
								<Button type="button" role="option" tabIndex={-1} aria-selected={modelKey(model) === value} variant="ghost" onClick={() => pick(model)}>
									<span className="model-select-label"><ModelTitle model={model} /><small>{modelKey(model)}</small></span>
									{modelKey(model) === value && <Check />}
								</Button>
							</Fade>)}
						</AnimatePresence>
					</div>
				</ListScroll>
				{visible.length === 0 && <p className="model-select-empty">{filter.trim() ? "无匹配模型" : "暂无可用模型"}</p>}
			</PopoverContent>
		</Popover>
	);
}
