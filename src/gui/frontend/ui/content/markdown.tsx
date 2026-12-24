import { createContext, isValidElement, lazy, memo, Suspense, useContext, useMemo, useState, type ComponentProps } from "react";
import Markdown, { defaultUrlTransform, type Components, type ExtraProps, type UrlTransform } from "react-markdown";
import rehypeRaw from "rehype-raw";
import { markdownPlugins } from "../../../shared/markdown.ts";
import { streamingMarkdown } from "./streaming-markdown.ts";
import { Hint } from "../floating/tooltip.tsx";
import { copyMenu } from "../platform/copy-menu.ts";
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
	return <Streaming value={active}>
		<div className="streaming-markdown"><MarkdownText text={text} reveal={revealMounted} /></div>
	</Streaming>;
}

const MathFormula = lazy(() => import("./math-formula.tsx"));

function MarkdownSpan({ node, children, ...props }: ComponentProps<"span"> & ExtraProps) {
	const start = node?.properties.dataTextStart;
	if (typeof start === "number" && typeof children === "string") return <RevealedText text={children} start={start} />;
	const source = node?.properties.dataMathSource;
	const tex = node?.properties.dataMathTex;
	if (typeof source !== "string" || typeof tex !== "string") return <span {...props}>{children}</span>;
	const display = node?.properties.dataMathDisplay !== undefined;
	return <Suspense fallback={<span className={display ? "math-formula math-display" : "math-formula"}>{source}</span>}>
		<MathFormula tex={tex} source={source} display={display} />
	</Suspense>;
}

const MarkdownSource = createContext("");

function MarkdownLiteral({ node }: ExtraProps) {
	const source = useContext(MarkdownSource);
	const position = node?.position;
	return position && source.slice(position.start.offset, position.end.offset);
}

function MarkdownLink({ href = "", children, node }: ComponentProps<"a"> & ExtraProps) {
	const files = useContext(FileLinksContext);
	const path = href && files?.resolve(href);
	if (files && path) return <Hint content={path}><a href={fileLinkHref(path)} onContextMenu={copyMenu(path)} onClick={(event) => {
		event.preventDefault();
		files.openFile(path);
	}}>{children}</a></Hint>;
	return <ExternalLink href={href} fallback={<MarkdownLiteral node={node} />}>{children}</ExternalLink>;
}

function MarkdownImage({ src, alt, node }: ComponentProps<"img"> & ExtraProps) {
	const files = useContext(FileLinksContext);
	const path = files && typeof src === "string" && files.resolve(src);
	return path ? files.renderImage(path, alt || path, src) : <MarkdownLiteral node={node} />;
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

function MarkdownCode({ children: child, node, ...props }: ComponentProps<"pre"> & ExtraProps) {
	const streaming = useContext(Streaming);
	const code = isValidElement<ComponentProps<"code">>(child) && child.type === "code" ? child.props : undefined;
	const text = code?.children ?? "";
	if (!code || typeof text !== "string") return <pre {...props}>{child}</pre>;
	const language = code.className?.replace(/^language-/, "") ?? "text";
	if (language.toLowerCase() === "mermaid") return <MermaidBlock text={text} streaming={streaming} />;
	return <CodeBlock text={text} label={language === "text" ? "代码" : language} language={language} highlight={!streaming} />;
}

const htmlPlugins = [rehypeRaw];
const revealPlugins = [...htmlPlugins, rehypeTextReveal];
export const MarkdownText = memo(function MarkdownText({ text, reveal = false }: { text: string; reveal?: boolean }) {
	const streaming = useContext(Streaming);
	const plugins = useMemo(() => streaming ? [...markdownPlugins, streamingMarkdown()] : markdownPlugins, [streaming]);
	const source = useMemo(() => stripAnsi(text), [text]);
	const content = <MarkdownSource value={source}>
		<Markdown remarkPlugins={plugins} rehypePlugins={reveal ? revealPlugins : htmlPlugins}
			components={markdownComponents} urlTransform={markdownUrl}>{source}</Markdown>
	</MarkdownSource>;
	return reveal ? <TextReveal text={source} active={streaming}>{content}</TextReveal> : content;
});
