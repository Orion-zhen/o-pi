import { useRef, useState, type PointerEvent } from "react";
import { History, Search } from "lucide-react";
import { IconButton, ToolbarIconButton } from "@/ui/controls/icon-button.tsx";
import { SearchInput } from "@/ui/controls/search-input.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "@/ui/floating/dropdown-menu.tsx";

export function InputHistory({ history, select, focusEditor, inMenu }: {
	history: string[]; select: (text: string) => void; focusEditor: () => void; inMenu: boolean;
}) {
	const Trigger = inMenu ? IconButton : ToolbarIconButton;
	const [search, setSearch] = useState("");
	const trigger = useRef<HTMLButtonElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const searchInput = useRef<HTMLInputElement>(null);
	const preserveSearchFocus = (event: PointerEvent<HTMLDivElement>) => {
		if (document.activeElement === searchInput.current) event.preventDefault();
	};
	const filter = search.toLowerCase();
	const entries = history.map((text, index) => ({ text, index })).filter(({ text }) => text.toLowerCase().includes(filter)).reverse();
	return (
		<DropdownMenu modal={false} onOpenChange={(open) => { if (open) setSearch(""); }}>
			<DropdownMenuTrigger asChild>
				<Trigger ref={trigger} label="输入历史" disabled={!history.length}>
					<History />{inMenu && "输入历史"}
				</Trigger>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				className="history-menu"
				onKeyDownCapture={(event) => {
					if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
					event.stopPropagation();
					const inSearch = event.target === searchInput.current;
					if (!event.shiftKey && !inSearch) { event.preventDefault(); searchInput.current?.focus(); }
					else if (event.shiftKey && inSearch && entries.length) { event.preventDefault(); event.currentTarget.focus(); }
					else trigger.current?.focus();
				}}
				onEscapeKeyDown={focusEditor}
				onCloseAutoFocus={(event) => event.preventDefault()}
			>
				<DropdownMenuLabel>输入历史</DropdownMenuLabel>
				<div ref={list} className="history-menu-list">
					{entries.map(({ text, index }) => (
						<DropdownMenuItem key={index} className="hover:bg-accent hover:text-accent-foreground" onSelect={() => { select(text); focusEditor(); }} onPointerMove={preserveSearchFocus} onPointerLeave={preserveSearchFocus}>
							{text.slice(0, 120)}
						</DropdownMenuItem>
					))}
					{entries.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground" role="status">无匹配的输入历史</p>}
				</div>
				<div className="history-menu-search">
					<SearchInput
						icon={Search}
						ref={searchInput}
						aria-label="搜索输入历史"
						placeholder="搜索输入历史…"
						value={search}
						onValueChange={setSearch}
						onKeyDown={(event) => {
							if (event.key === "Escape") return;
							event.stopPropagation();
							if (event.nativeEvent.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
							if (event.key === "ArrowDown" || event.key === "ArrowUp") {
								const items = list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
								const item = items?.[event.key === "ArrowDown" ? 0 : items.length - 1];
								if (item) { event.preventDefault(); item.focus(); }
							}
						}}
					/>
				</div>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
