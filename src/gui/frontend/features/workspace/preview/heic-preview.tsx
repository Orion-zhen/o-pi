import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/ui/controls/button.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { ImageViewport } from "@/ui/media/image-viewport.tsx";
import type { HeicPixels, HeicPixelsResult } from "../../../../../harness/platform/media/heic/types.ts";
import type { HeicPreviewRequest } from "./heic-preview-worker.ts";

interface OpenImage extends Pick<HeicPixels, "imageCount" | "primaryIndex"> {
	worker: Worker;
	index: number;
	frame: HeicPixelsResult | undefined;
}

export default function HeicPreview({ url, size, alt }: { url: string; size: number; alt: string }) {
	const [image, setImage] = useState<OpenImage | { error: string }>();
	const [attempt, setAttempt] = useState(0);
	const receive = useEffectEvent((worker: Worker, frame: HeicPixelsResult) => {
		if (image && !("error" in image)) return setImage({ ...image, frame });
		if ("error" in frame) {
			worker.terminate();
			return setImage(frame);
		}
		const { imageCount, primaryIndex } = frame;
		setImage({ worker, imageCount, primaryIndex, index: primaryIndex, frame });
	});
	useEffect(() => {
		setImage(undefined);
		const worker = new Worker(new URL("./heic-preview-worker.ts", import.meta.url), { type: "module" });
		worker.onmessage = ({ data }: MessageEvent<HeicPixelsResult>) => receive(worker, data);
		worker.onerror = (event) => {
			event.preventDefault();
			worker.terminate();
			setImage({ error: event.message });
		};
		worker.postMessage({ kind: "open", url: new URL(url, document.baseURI).href } satisfies HeicPreviewRequest);
		return () => { worker.onmessage = null; worker.onerror = null; worker.terminate(); };
	}, [url, attempt]);
	if (!image) return <p className="file-hint" role="status">正在加载 HEIC 图片…</p>;
	if ("error" in image) return <div className="file-hint"><p role="alert">HEIC 读取失败：{image.error}</p>
		<Button variant="outline" size="sm" onClick={() => setAttempt(attempt + 1)}>重试 HEIC</Button></div>;

	const { frame } = image;
	const busy = !frame;
	const show = (index: number) => {
		// 切图期间禁用导航，释放上一张的像素缓冲。单帧解码失败仍可切到其他图片。
		setImage({ ...image, index, frame: undefined });
		image.worker.postMessage({ kind: "select", index } satisfies HeicPreviewRequest);
	};
	const navigation = image.imageCount > 1 && <>
		<IconButton label="上一张图片" size="icon-sm" disabled={busy || image.index === 0} onClick={() => show(image.index - 1)}><ChevronLeft /></IconButton>
		<form onSubmit={(event) => {
			event.preventDefault();
			show(Number(new FormData(event.currentTarget).get("image")) - 1);
		}}>
			<input key={image.index} name="image" aria-label="图片序号" type="number" min={1} max={image.imageCount} required
				defaultValue={image.index + 1} disabled={busy} />
			<span aria-label="图片总数"> / {image.imageCount}</span>
		</form>
		<IconButton label="下一张图片" size="icon-sm" disabled={busy || image.index + 1 === image.imageCount} onClick={() => show(image.index + 1)}><ChevronRight /></IconButton>
		{image.index === image.primaryIndex && <span className="text-muted-foreground">主图</span>}
	</>;
	return <ImageViewport dimensions={frame && !("error" in frame) ? frame : undefined} size={size} toolbar={navigation}>
		{(style) => !frame ? <p className="media-hint" role="status">正在解码图片…</p>
			: "error" in frame ? <p className="media-hint" role="alert">图片解码失败：{frame.error}</p>
			: <HeicCanvas pixels={frame} style={style} alt={`${alt}，第 ${image.index + 1} 张`} />}
	</ImageViewport>;
}

function HeicCanvas({ pixels, style, alt }: { pixels: HeicPixels; style: CSSProperties; alt: string }) {
	const ref = useRef<HTMLCanvasElement>(null);
	useLayoutEffect(() => {
		const canvas = ref.current;
		if (!canvas) return;
		const context = canvas.getContext("2d");
		if (!context) throw new Error("无法创建 HEIC 显示画布。");
		context.putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0);
		return () => { canvas.width = 0; canvas.height = 0; };
	}, [pixels]);
	return <canvas ref={ref} width={pixels.width} height={pixels.height} className="file-preview-image" style={style} role="img" aria-label={alt} />;
}
