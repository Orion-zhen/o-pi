import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, type ReactNode, type RefObject } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { X } from "lucide-react";
import { IconButton } from "../controls/icon-button.tsx";
import { Dialog, DialogClose, DialogTitle } from "../dialogs/dialog.tsx";
import { fade } from "../motion/transitions.ts";
import { Hint } from "../floating/tooltip.tsx";
import { ImageViewer } from "./image-viewer.tsx";
import "./image-preview.css";

type Preview = { id: string; src: string; alt: string; trigger: HTMLButtonElement; source: HTMLImageElement };
const ImagePreviewContext = createContext<{
	open: (image: Preview) => void;
	update: (id: string, src: string, alt: string) => void;
	activeId: string | undefined;
} | undefined>(undefined);

export function ImagePreviewProvider({ sessionId, fallbackFocus, children }: {
	sessionId: string | null; fallbackFocus: RefObject<HTMLElement | null>; children: ReactNode;
}) {
	const [image, setImage] = useState<(Preview & { sessionId: string | null })>();
	const [visible, setVisible] = useState(false);
	useEffect(() => setVisible(false), [sessionId]);
	const open = useCallback((image: Preview) => { setImage({ ...image, sessionId }); setVisible(true); }, [sessionId]);
	const update = useCallback((id: string, src: string, alt: string) => {
		setImage((current) => current?.id === id && (current.src !== src || current.alt !== alt) ? { ...current, src, alt } : current);
	}, []);
	const preview = useMemo(() => ({ open, update, activeId: image?.id }), [open, update, image?.id]);
	return <ImagePreviewContext value={preview}>
		{children}
		<AnimatePresence onExitComplete={() => { if (!visible) setImage(undefined); }}>
			{visible && image && image.sessionId === sessionId && <ImagePreviewDialog key={image.id} image={image} close={() => setVisible(false)}
				restoreFocus={() => (image.trigger.isConnected ? image.trigger : fallbackFocus.current)?.focus({ preventScroll: true })} />}
		</AnimatePresence>
	</ImagePreviewContext>;
}

export function ImagePreviewButton({ src, alt, hint, children }: { src: string | undefined; alt: string; hint?: string; children: ReactNode }) {
	const preview = useContext(ImagePreviewContext);
	const id = useId();
	const update = preview?.update;
	useEffect(() => { if (src) update?.(id, src, alt); }, [id, src, alt, update]);
	if (!preview) throw new Error("缺少图片预览上下文。");
	const button = <button type="button" className="image-preview-trigger" aria-label={`查看大图：${alt}`} aria-haspopup="dialog" disabled={!src}
		data-previewing={preview.activeId === id || undefined}
		onClick={(event) => {
			const source = event.currentTarget.querySelector("img");
			if (src && source) preview.open({ id, src, alt, trigger: event.currentTarget, source });
		}}>
		{children}
	</button>;
	return hint ? <Hint content={hint}>{button}</Hint> : button;
}

function ImagePreviewDialog({ image, close, restoreFocus }: { image: Preview; close: () => void; restoreFocus: () => void }) {
	const present = useIsPresent();
	return <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
		<DialogPrimitive.Portal forceMount container={document.getElementById("root")}>
			<DialogPrimitive.Overlay asChild>
				<div className="modal-layer image-preview-layer">
					<motion.div {...fade} className="image-preview-backdrop" aria-hidden="true" />
					<DialogPrimitive.Content className="image-preview-dialog" aria-describedby={undefined} inert={!present} aria-hidden={!present}
						onClick={(event) => { if (event.target === event.currentTarget) close(); }}
						onOpenAutoFocus={(event) => { event.preventDefault(); if (event.target instanceof HTMLElement) event.target.focus(); }}
						onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}
						onEscapeKeyDown={(event) => {
							if (event.target instanceof HTMLInputElement) event.preventDefault();
						}}
						onKeyDown={(event) => {
							// 工具提示或通知在最上层时，Radix 不会把 Escape 交给预览框。
							if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
						}}>
						<DialogTitle className="sr-only">图片预览</DialogTitle>
						<DialogClose asChild><IconButton asChild className="image-preview-close" label="关闭图片预览"><motion.button {...fade}><X /></motion.button></IconButton></DialogClose>
						<ImageViewer url={image.src} alt={image.alt} transitionSource={image.source} onBackgroundClick={close} />
					</DialogPrimitive.Content>
				</div>
			</DialogPrimitive.Overlay>
		</DialogPrimitive.Portal>
	</Dialog>;
}
