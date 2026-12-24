import { useCallback, useState } from "react";
import { ArrowUp, Folder, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Fade, ListItem } from "@/ui/motion/animated.tsx";
import type { GlobalQuery, DirectoryListing, Query } from "../../../../protocol/queries.ts";
import { useRemote } from "@/connection/use-remote.ts";
import { Button } from "@/ui/controls/button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { Input } from "@/ui/controls/input.tsx";
import { SearchInput } from "@/ui/controls/search-input.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/ui/dialogs/dialog.tsx";

interface Props {
	gui: { globalQuery: Query<GlobalQuery> };
	initial: string; close: () => void;
	selection: { run(path: string): void; pending: boolean; error: string; reset(): void };
}
export function DirectoryBrowser(props: Props) { return <DirectoryDialog key={props.initial} {...props} />; }

function DirectoryDialog({ gui, initial, selection, close }: Props) {
	const [path, setPath] = useState(initial);
	const [filter, setFilter] = useState("");
	const [request, setRequest] = useState({ path: initial });
	const [directory, setDirectory] = useState<DirectoryListing>();
	const selecting = selection.pending;
	const load = useCallback(() => gui.globalQuery({ query: "directories", path: request.path }), [gui.globalQuery, request]);
	const { result } = useRemote(load);
	const nextDirectory = result.state === "loading" ? directory : result.state === "ready" ? result.value : undefined;
	if (nextDirectory !== directory) {
		setDirectory(nextDirectory);
		if (nextDirectory) { setPath(nextDirectory.path); setFilter(""); }
	}
	const pending = result.state === "loading" || selecting;
	const browse = (path: string) => { selection.reset(); setRequest({ path }); };
	return <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
		<DialogContent className="directory-browser">
			<header className="flex shrink-0 items-center justify-between gap-2">
				<DialogTitle>选择工作目录</DialogTitle>
				<DialogClose asChild><IconButton label="关闭目录选择"><X /></IconButton></DialogClose>
			</header>
			<DialogDescription>浏览 opi-web 所在机器的目录。</DialogDescription>
			<Feedback compact message={selection.error} tone="error" />
			<Feedback compact message={result.state === "error" ? result.message : ""} tone="error" />
			<form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); browse(path); }}>
				<Input aria-label="工作目录" value={path} onChange={(event) => setPath(event.target.value)} />
				<Button type="submit" variant="outline" disabled={pending || !path.trim()}>前往</Button>
			</form>
			<SearchInput aria-label="筛选目录" placeholder="筛选目录" value={filter} onValueChange={setFilter} />
			<AnimatePresence mode="popLayout">{directory && <Fade key={directory.path} className="directory-page">
				<Button variant="ghost" className="justify-start" disabled={pending || directory.parent === directory.path}
					onClick={() => browse(directory.parent)}><ArrowUp />上级目录</Button>
				<motion.ul layoutScroll className="directory-list" aria-label="目录列表">
					<AnimatePresence initial={false} mode="popLayout">{directory.children.filter(child => child.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase())).map(child =>
						<ListItem key={child.path}><Button variant="ghost" disabled={pending} onClick={() => browse(child.path)}><Folder /><span>{child.name}</span></Button></ListItem>)}
					</AnimatePresence>
					{!directory.children.length && <li>无子目录</li>}
				</motion.ul>
				<Button disabled={pending} onClick={() => selection.run(directory.path)}>选择此目录</Button>
			</Fade>}</AnimatePresence>
			<Feedback message={result.state === "loading" ? "读取中…" : ""} />
		</DialogContent>
	</Dialog>;
}
