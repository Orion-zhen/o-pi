import { fileResourceUrl } from "../../../../shared/file-resource.ts";
import { lazy, Suspense, useState } from "react";
import { AnimatePresence } from "motion/react";
import { Fade, InlineFade } from "@/ui/motion/animated.tsx";
import { BookOpen, CodeXml, FileDiff as FileDiffIcon, FileText, X } from "lucide-react";
import { AlignLeft, WrapText } from "lucide";
import { MorphIcon } from "morphicons/react";
import { nativeFileEvents } from "../native-file.ts";
import { ReferenceFileButton } from "../reference-file-button.tsx";
import type { FilePreview as Preview } from "../../../../../protocol/workspace.ts";
import type { Remote } from "@/connection/use-remote.ts";
import { MarkdownText } from "@/ui/content/markdown.tsx";
import { SourceCode } from "@/ui/content/source-code.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { ToggleGroup, ToggleGroupItem } from "@/ui/controls/toggle-group.tsx";
import { ImageViewer } from "@/ui/media/image-viewer.tsx";
import { isHeicMimeType } from "../../../../../harness/platform/media/heic/types.ts";
import "./file-preview.css";

const PdfPreview = lazy(() => import("./pdf-preview.tsx"));
const HeicPreview = lazy(() => import("./heic-preview.tsx"));
const FileDiff = lazy(() => import("./file-diff.tsx").then((module) => ({ default: module.FileDiff })));

const hiddenWrap = { width: 0, marginRight: "-0.25rem", opacity: 0 };

type FileView = "markdown" | "content" | "diff";

function FileDocument({ preview, view, wrap }: { preview: Preview; view: FileView; wrap: boolean }) {
	if (view === "diff") return <Suspense fallback={<p className="file-hint" role="status">正在加载差异查看器…</p>}>
		{preview.diffs.map((part) => <FileDiff key={part.title} path={preview.path} text={part.text} title={part.title} />)}
	</Suspense>;
	const content = preview.content;
	if (content.kind === "deleted") return <p className="file-hint">文件已删除。</p>;
	if (content.kind === "unavailable") return <p className="file-hint">{content.reason}</p>;
	if (content.kind === "text") return view === "markdown"
		? <article className="message file-markdown" aria-label="文件内容"><MarkdownText text={content.text} /></article>
		: <div className="code-block file-code"><SourceCode path={preview.path} text={content.text} wrap={wrap} label="文件内容" /></div>;
	const url = fileResourceUrl(content);
	if (content.kind === "image") return isHeicMimeType(content.mime)
		? <Suspense fallback={<p className="file-hint" role="status">正在加载 HEIC 查看器…</p>}>
			<HeicPreview key={url} url={url} alt={preview.path} size={content.size} />
		</Suspense>
		: <ImageViewer key={url} url={url} alt={preview.path} size={content.size} />;
	return <Suspense fallback={<p className="file-hint" role="status">正在加载 PDF 阅读器…</p>}>
		<PdfPreview url={url} size={content.size} />
	</Suspense>;
}

export function FilePreviewPanel({ cwd, setError, preview: selection, referenceFile, close }: {
	cwd: string; setError: (message: string) => void;
	preview: { path: string; result: Remote<Preview> }; referenceFile: (path: string) => boolean; close: () => void;
}) {
	const [selected, setSelected] = useState<FileView>("diff");
	const [wrap, setWrap] = useState(true);
	const result = selection.result;
	const preview = result.state === "ready" ? result.value : undefined;
	const media = preview?.content.kind === "image" || preview?.content.kind === "pdf";
	const markdown = preview?.content.kind === "text" && /\.(md|markdown)$/i.test(preview.path);
	const hasDiff = Boolean(preview?.diffs.length);
	const view = selected === "diff" && hasDiff ? "diff"
		: markdown && selected !== "content" ? "markdown" : "content";
	const name = selection.path.split("/").at(-1);
	return <div className="file-preview" data-wrap={wrap} data-media={media}>
		<div className="file-preview-heading">
			<strong className="file-preview-path" {...(preview && preview.content.kind !== "deleted" ? nativeFileEvents(cwd, selection.path, true, setError) : {})}>{name}</strong>
			{(markdown || hasDiff) && <ToggleGroup animated type="single" size="sm" className="file-preview-modes" data-markdown={markdown} aria-label="文件视图" value={view}
				onValueChange={(value) => { if (value === "markdown" || value === "content" || value === "diff") setSelected(value); }}>
				{markdown && <ToggleGroupItem value="markdown"><BookOpen aria-hidden="true" />预览</ToggleGroupItem>}
				<ToggleGroupItem value="content">
					{markdown ? <><CodeXml aria-hidden="true" />源码</> : <><FileText aria-hidden="true" />内容</>}
				</ToggleGroupItem>
				{hasDiff && <ToggleGroupItem value="diff"><FileDiffIcon aria-hidden="true" />差异</ToggleGroupItem>}
			</ToggleGroup>}
			<AnimatePresence initial={false}>{preview && !media && view !== "markdown" && <InlineFade className="flex shrink-0 overflow-clip"
				initial={hiddenWrap} animate={{ width: "auto", marginRight: "0rem", opacity: 1 }} exit={hiddenWrap}>
				<IconButton label="自动折行" size="icon-sm" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
					<MorphIcon icon={wrap ? WrapText : AlignLeft} spring="smooth" size="1em" />
				</IconButton>
			</InlineFade>}</AnimatePresence>
			<ReferenceFileButton path={selection.path} referenceFile={referenceFile} placement="preview" disabled={!preview || preview.content.kind === "deleted"} />
			<IconButton label="关闭文件预览" size="icon-sm" onClick={close}><X /></IconButton>
		</div>
		{preview?.diffError && <Feedback compact tone="warning" message={`Git 差异不可用：${preview.diffError}`} />}
		<div className="file-preview-body" tabIndex={0} aria-label="文件正文">
			<AnimatePresence initial={false} mode="wait"><Fade key={`${result.state}-${view}`}>
			{result.state === "loading" ? <Feedback message="正在读取文件…" />
				: result.state === "error" ? <Feedback compact tone="error" message={result.message} />
				: <FileDocument preview={result.value} view={view} wrap={wrap} />}
			</Fade></AnimatePresence>
		</div>
	</div>;
}
