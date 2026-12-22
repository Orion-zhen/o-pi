import { createMermaid } from "mermaid";
import type { MermaidAppearance } from "./mermaid-appearance.ts";
import { MAX_MERMAID_SOURCE_LENGTH, validateMermaidSource } from "./mermaid-source.ts";

export async function renderMermaid(source: string, appearance: MermaidAppearance, signal: AbortSignal): Promise<string> {
	signal.throwIfAborted();
	validateMermaidSource(source);
	// 每张图独立读取合并源码配置后的主题，避免并发渲染时混用画布颜色。
	const mermaid = createMermaid();
	let background: string | undefined;
	await mermaid.registerPlugins([{
		kind: "extension", id: "opi-canvas",
		postRender(_, { theme }) { background = theme.value("background"); },
	}]);
	signal.throwIfAborted();
	const { svg, width, height } = await mermaid.render("opi-mermaid", source, { config: {
		...appearance,
		themeVariables: { fontFamily: appearance.fontFamily, fontSize: `${appearance.fontSize}px` },
		securityLevel: "stricter",
		imageLabels: false,
		maxTextSize: MAX_MERMAID_SOURCE_LENGTH,
		maxEdges: 200,
		secure: ["fontFamily", "fontSize"],
	} });
	signal.throwIfAborted();
	const document = new DOMParser().parseFromString(svg, "image/svg+xml");
	const root = document.documentElement;
	if (!(root instanceof SVGSVGElement)) throw new Error("图表未生成有效的 SVG。");
	if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) throw new Error("图表没有有效的尺寸。");
	if (!background) throw new Error("图表主题缺少画布颜色。");
	// 固有尺寸来自 Mermaid，不绑定聊天容器宽度。CSS 负责等比例缩略展示。
	root.setAttribute("width", String(width));
	root.setAttribute("height", String(height));
	root.style.removeProperty("max-width");
	root.style.backgroundColor = background;
	const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;
	const image = new Image();
	image.src = url;
	await image.decode();
	signal.throwIfAborted();
	return url;
}
