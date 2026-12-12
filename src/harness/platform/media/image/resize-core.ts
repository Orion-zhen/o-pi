import type { ModelImageResizeOptions } from "@earendil-works/pi-ai";
import { applyExifOrientation } from "./exif-orientation.ts";
import { loadPhoton } from "./photon.ts";

export interface ResizedImage {
	data: string; // base64
	mimeType: string;
	originalWidth: number;
	originalHeight: number;
	width: number;
	height: number;
	wasResized: boolean;
}

export const IMAGE_RESIZE_WORKER_RESPONSE_TYPE = "pi:image-resize-response";

export type ResizeImageWorkerResponse =
	| { type: typeof IMAGE_RESIZE_WORKER_RESPONSE_TYPE; result: ResizedImage | null }
	| { type: typeof IMAGE_RESIZE_WORKER_RESPONSE_TYPE; error: string };

interface EncodedCandidate {
	data: string;
	encodedSize: number;
	mimeType: string;
}

function encodeCandidate(buffer: Uint8Array, mimeType: string): EncodedCandidate {
	const data = Buffer.from(buffer).toString("base64");
	return {
		data,
		encodedSize: Buffer.byteLength(data, "utf-8"),
		mimeType,
	};
}

export async function resizeImageInProcess(
	inputBytes: Uint8Array,
	mimeType: string,
	options?: ModelImageResizeOptions,
): Promise<ResizedImage | null> {
	const { maxWidth = 2000, maxHeight = 2000, maxBytes = 4.5 * 1024 * 1024, jpegQuality = 80 } = options ?? {};
	const inputBase64Size = Math.ceil(inputBytes.byteLength / 3) * 4;

	const photon = await loadPhoton();
	if (!photon) {
		return null;
	}

	let image: ReturnType<typeof photon.PhotonImage.new_from_byteslice> | undefined;
	try {
		const rawImage = photon.PhotonImage.new_from_byteslice(inputBytes);
		image = applyExifOrientation(photon, rawImage, inputBytes);
		if (image !== rawImage) rawImage.free();

		const originalWidth = image.get_width();
		const originalHeight = image.get_height();

		if (originalWidth <= maxWidth && originalHeight <= maxHeight && inputBase64Size < maxBytes) {
			return {
				data: Buffer.from(inputBytes).toString("base64"),
				mimeType,
				originalWidth,
				originalHeight,
				width: originalWidth,
				height: originalHeight,
				wasResized: false,
			};
		}

		let targetWidth = originalWidth;
		let targetHeight = originalHeight;

		if (targetWidth > maxWidth) {
			targetHeight = Math.round((targetHeight * maxWidth) / targetWidth);
			targetWidth = maxWidth;
		}
		if (targetHeight > maxHeight) {
			targetWidth = Math.round((targetWidth * maxHeight) / targetHeight);
			targetHeight = maxHeight;
		}

		const original = image;
		const engine = photon;
		const otherQualities = [85, 70, 55, 40].filter(quality => quality !== jpegQuality);
		function tryEncodings(width: number, height: number): [EncodedCandidate, EncodedCandidate, ...EncodedCandidate[]] {
			const resized = engine.resize(original, width, height, engine.SamplingFilter.Lanczos3);
			try {
				const jpeg = (quality: number) => encodeCandidate(resized.get_bytes_jpeg(quality), "image/jpeg");
				return [encodeCandidate(resized.get_bytes(), "image/png"), jpeg(jpegQuality), ...otherQualities.map(jpeg)];
			} finally {
				resized.free();
			}
		}

		let currentWidth = targetWidth;
		let currentHeight = targetHeight;

		while (true) {
			const [png, jpeg, ...otherJpegs] = tryEncodings(currentWidth, currentHeight);

			const preferred = jpeg.encodedSize < png.encodedSize ? [jpeg, png] : [png, jpeg];
			for (const candidate of [...preferred, ...otherJpegs]) {
				if (candidate.encodedSize < maxBytes) {
					return {
						data: candidate.data,
						mimeType: candidate.mimeType,
						originalWidth,
						originalHeight,
						width: currentWidth,
						height: currentHeight,
						wasResized: true,
					};
				}
			}

			if (currentWidth === 1 && currentHeight === 1) {
				break;
			}

			const nextWidth = currentWidth === 1 ? 1 : Math.max(1, Math.floor(currentWidth * 0.75));
			const nextHeight = currentHeight === 1 ? 1 : Math.max(1, Math.floor(currentHeight * 0.75));
			if (nextWidth === currentWidth && nextHeight === currentHeight) {
				break;
			}

			currentWidth = nextWidth;
			currentHeight = nextHeight;
		}

		return null;
	} catch {
		return null;
	} finally {
		if (image) {
			image.free();
		}
	}
}
