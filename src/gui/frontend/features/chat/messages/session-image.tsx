import { useCallback, useState } from "react";
import { inView } from "motion";
import { ImagePreviewButton } from "@/ui/media/image-preview.tsx";
import { usePayloadQuery } from "@/connection/query-context.ts";

export function SessionImage({ id, mime }: { id: string; mime: string }) {
	const query = usePayloadQuery();
	const [loaded, setLoaded] = useState<{ id: string; data: string }>();
	const [error, setError] = useState("");
	const watch = useCallback((element: HTMLImageElement | null) => {
		if (!element) return;
		let cancelled = false;
		setError("");
		const stop = inView(element, () => {
			void query({ query: "image", id }).then(
				(data) => { if (!cancelled) setLoaded({ id, data }); },
				(error: unknown) => { if (!cancelled) setError(String(error)); },
			);
		});
		return () => { cancelled = true; stop(); };
	}, [id, query]);
	const value = loaded?.id === id ? loaded.data : undefined;
	const src = value ? `data:${mime};base64,${value}` : undefined;
	return <>{error && <span role="alert">{error}</span>}<ImagePreviewButton src={src} alt="会话图片">
		<img ref={watch} className="attachment" src={src} alt="会话图片" loading="lazy" />
	</ImagePreviewButton></>;
}
