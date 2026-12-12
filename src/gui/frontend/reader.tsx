import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Download, GitBranch, X } from "lucide-react";
import type { SessionExport } from "../shared/session-export.ts";
import type { GuiQuery, GuiQueryResults } from "../shared/protocol/queries.ts";
import { GuiHistory } from "../shared/projection/history.ts";
import { GuiPayloads } from "../shared/projection/payloads.ts";
import { GuiQueryContext } from "@/connection/query-context.ts";
import { Transcript } from "@/features/chat/transcript/transcript.tsx";
import { TranscriptViewport } from "@/features/chat/transcript/transcript-viewport.tsx";
import { locateBranch } from "@/features/chat/transcript/transcript-location.ts";
import { useTranscriptScroll } from "@/features/chat/transcript/use-transcript-scroll.ts";
import { usePreferences } from "@/features/preferences/use-preferences.ts";
import { SessionTree } from "@/features/sessions/session-tree.tsx";
import { Button } from "@/ui/button.tsx";
import { Disclosure } from "@/ui/disclosure.tsx";
import { DisclosureMemory, DisclosureMemoryContext } from "@/ui/disclosure-memory.ts";
import { download } from "@/ui/download.ts";
import { IconButton } from "@/ui/icon-button.tsx";
import { ImagePreviewProvider } from "@/ui/media/image-preview.tsx";
import { applyMotionTokens } from "@/ui/motion/transitions.ts";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@/ui/sheet.tsx";
import { TooltipProvider } from "@/ui/tooltip.tsx";
import "./chat-styles.ts";
import "@/features/sessions/sessions.css";

function readSession(): SessionExport {
	const encoded = document.getElementById("session-data")?.textContent;
	if (!encoded) throw new Error("缺少会话数据。");
	const binary = atob(encoded);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return JSON.parse(new TextDecoder().decode(bytes));
}

const data = readSession();
const payloads = new GuiPayloads();
const labels = new Map<string, string | undefined>();
const latestChild = new Map<string, string>();
for (const entry of data.entries) {
	if (entry.type === "label") labels.set(entry.targetId, entry.label);
	if (entry.parentId) latestChild.set(entry.parentId, entry.id);
}
const entries = new GuiHistory(payloads).projectEntries(data.entries, id => labels.get(id));
const byId = new Map(entries.map(entry => [entry.id, entry]));
const memory = new DisclosureMemory();

function downloadTree() {
	const lines = [data.header, ...data.entries].map(entry => JSON.stringify(entry));
	download({ type: "download", name: `${data.header.id}.jsonl`, mimeType: "application/x-ndjson", content: lines.join("\n") + "\n" });
}

function JsonDetails({ value }: { value: unknown }) {
	return <pre className="system-prompt">{JSON.stringify(value, null, 2)}</pre>;
}

function query<Q extends GuiQuery>(request: Q): Promise<GuiQueryResults[Q["query"]]>;
async function query(request: GuiQuery) {
	switch (request.query) {
		case "image": return payloads.image(request.id);
		case "toolOutput": return payloads.toolOutput(request.id);
		default: throw new Error("离线会话无法访问工作区。");
	}
}

function Reader() {
	usePreferences(data.appearance, console.error);
	const main = useRef<HTMLElement>(null);
	const [open, setOpen] = useState(false);
	const [location, setLocation] = useState<{ leafId: string | null; target?: string }>({ leafId: data.leafId });
	const { leafId, target } = location;
	const transcript = useTranscriptScroll(leafId ?? undefined, undefined);
	const branch = useMemo(() => locateBranch(byId, leafId), [leafId]);
	const system = useMemo(() => branch.messages.filter(message => message.role === "system"), [branch]);
	useLayoutEffect(() => {
		if (target) transcript.toEntry(target);
	}, [location]);
	function locate(id: string) {
		let next = leafId && branch.entryIds.includes(id) ? leafId : id;
		if (next !== leafId) {
			let child = latestChild.get(next);
			while (child) {
				next = child;
				child = latestChild.get(next);
			}
		}
		setLocation({ leafId: next, target: id });
		setOpen(false);
	}
	return <TooltipProvider delayDuration={350}><ImagePreviewProvider sessionId={leafId} fallbackFocus={main}>
		<Sheet open={open} onOpenChange={setOpen}>
			<div className="app"><main className="main-panel" ref={main} tabIndex={-1}>
				<header className="topbar">
					<SheetTrigger asChild><IconButton label="会话树"><GitBranch /></IconButton></SheetTrigger>
					<div className="session-heading"><strong className="session-name">{data.name}</strong></div>
					{leafId !== data.leafId && <Button variant="outline" size="sm" onClick={() => setLocation({ leafId: data.leafId })}>返回导出分支</Button>}
				</header>
				<div className="conversation-canvas"><div className="transcript-shell">
					<TranscriptViewport transcript={transcript} sessionId={leafId}>
						<GuiQueryContext value={query}><DisclosureMemoryContext value={memory}>
							<Transcript source={{ messages: branch.messages, models: [], streamingMessage: null, liveTools: [], streaming: false, retrying: false, compacting: false }}
								entryIds={branch.entryIds} groups={[]} tail={branch.messages.length} clear={() => {}} prunedToolCallIds={branch.prunedToolCallIds} />
						</DisclosureMemoryContext></GuiQueryContext>
					</TranscriptViewport>
				</div></div>
			</main></div>
			<SheetContent className="max-w-lg gap-0" aria-describedby={undefined}>
				<div className="topbar"><SheetTitle className="flex-1">会话树</SheetTitle>
					<IconButton label="下载完整会话 JSONL" onClick={downloadTree}><Download /></IconButton>
					<SheetClose asChild><IconButton label="关闭会话树"><X /></IconButton></SheetClose>
				</div>
				<div className="panel-body" data-list-scroll>
					<SessionTree entries={entries} leafId={leafId} send={undefined} locate={locate} />
					{system.length > 0 && <Disclosure summary="分支系统消息" lazy><JsonDetails value={system} /></Disclosure>}
					<Disclosure summary="导出时的系统提示词" lazy><pre className="system-prompt">{data.systemPrompt}</pre></Disclosure>
					<Disclosure summary="导出时的工具定义" lazy><JsonDetails value={data.tools} /></Disclosure>
				</div>
			</SheetContent>
		</Sheet>
	</ImagePreviewProvider></TooltipProvider>;
}

const root = document.getElementById("root");
if (!root) throw new Error("缺少应用根节点。");
applyMotionTokens();
document.title = data.name;
createRoot(root).render(<Reader />);
