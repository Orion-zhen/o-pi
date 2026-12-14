import { createContext, isValidElement, lazy, memo, Suspense, useContext, useMemo, useState, type ComponentProps } from "react";
import Markdown, { defaultUrlTransform, type Components, type ExtraProps, type UrlTransform } from "react-markdown";
import { markdownPlugins } from "../../../shared/markdown.ts";
import { streamingMarkdown } from "./streaming-markdown.ts";
import { Hint } from "../tooltip.tsx";
import { CodeBlock } from "./code-block.tsx";
import { MermaidBlock } from "./mermaid-block.tsx";
import { FileLinksContext, fileLinkHref } from "./file-links.ts";
import { stripAnsi } from "./format.ts";
import { ExternalLink } from "./external-link.tsx";
import { TextReveal, RevealedText, rehypeTextReveal } from "./text-reveal.tsx";
import "./math.css";

export function StreamingText({ text, active }: { text: string; active: boolean }) {
	// 历史消息不安装动画层，流式结束后保留渲染结构。
	const [revealMounted, setRevealMounted] = useState(active);
	if (active && !revealMounted) setRevealMounted(true);
	const content = <MarkdownText text={text} reveal={revealMounted} />;
	return <Streaming value={active}>
		<div className="streaming-markdown">{revealMounted ? <TextReveal text={stripAnsi(text)} active={active}>{content}</TextReveal> : content}</div>
	</Streaming>;
}

const MathFormula = lazy(() => import("./math-formula.tsx"));

function MarkdownSpan({ node, children, ...props }: ComponentProps<"span"> & ExtraProps) {
	const start = node?.properties.dataTextStart;
	if (typeof start === "number" && typeof children === "string") return <RevealedText text={children} start={start} />;
	const source = node?.properties.dataMathSource;
	const tex = node?.properties.dataMathTex;
	if (typeof source !== "string" || typeof tex !== "string") return <span {...props}>{children}</span>;
	const display = node?.properties.dataMathDisplay === true;
	return <Suspense fallback={<span className={display ? "math-formula math-display" : "math-formula"}>{source}</span>}>
		<MathFormula tex={tex} source={source} display={display} />
	</Suspense>;
}

function MarkdownLink({ href, children }: ComponentProps<"a">) {
	const files = useContext(FileLinksContext);
	const path = href && files?.resolve(href);
	if (files && path) return <Hint content={path}><a href={fileLinkHref(path)} onClick={(event) => {
		event.preventDefault();
		files.openFile(path);
	}}>{children}</a></Hint>;
	return href ? <ExternalLink href={href}>{children}</ExternalLink> : <span>{children}</span>;
}

function MarkdownImage({ src, alt }: ComponentProps<"img">) {
	const files = useContext(FileLinksContext);
	const path = files && typeof src === "string" && files.resolve(src);
	return path ? files.renderImage(path, alt || path, src) : <span>[图片链接: {alt}]</span>;
}

const Streaming = createContext(false);
const markdownUrl: UrlTransform = (url, key, node) =>
	(node.tagName === "a" && key === "href") || (node.tagName === "img" && key === "src") ? url : defaultUrlTransform(url);
const markdownComponents: Components = {
	span: MarkdownSpan,
	pre: MarkdownCode,
	a: MarkdownLink,
	img: MarkdownImage,
};

function MarkdownCode({ children: child }: ComponentProps<"pre">) {
	const streaming = useContext(Streaming);
	if (!isValidElement<{ children?: string; className?: string }>(child)) throw new Error("代码块需要单个 React 元素");
	const language = child.props.className?.replace(/^language-/, "") ?? "text";
	if (language.toLowerCase() === "mermaid") return <MermaidBlock text={child.props.children ?? ""} streaming={streaming} />;
	return <CodeBlock text={child.props.children ?? ""} label={language === "text" ? "代码" : language} language={language} highlight={!streaming} />;
}

const revealPlugins = [rehypeTextReveal];
export const MarkdownText = memo(function MarkdownText({ text, reveal = false }: { text: string; reveal?: boolean }) {
	const streaming = useContext(Streaming);
	const plugins = useMemo(() => streaming ? [...markdownPlugins, streamingMarkdown()] : markdownPlugins, [streaming]);
	return <Markdown remarkPlugins={plugins} rehypePlugins={reveal ? revealPlugins : undefined}
		components={markdownComponents} urlTransform={markdownUrl}>{stripAnsi(text)}</Markdown>;
});
