import type { ModelImageResizeOptions } from "@earendil-works/pi-ai";
import { applyExifOrientation } from "./exif-orientation.ts";
import { loadPhoton, type PhotonImageType } from "./photon.ts";

export interface ResizedImage {
	data: string; // base64
	mimeType: string;
	originalWidth: number;
	originalHeight: number;
	width: number;
	height: number;
	wasResized: boolean;
}

export interface ResizeImageRequest {
	inputBytes: Uint8Array;
	mimeType: string;
	options: ModelImageResizeOptions | undefined;
}

function base64Size(bytes: Uint8Array): number {
	return Math.ceil(bytes.byteLength / 3) * 4;
}

function encodeWithinBudget(image: PhotonImageType, jpegQuality: number, maxBytes: number) {
	const png = image.get_bytes();
	const jpeg = image.get_bytes_jpeg(jpegQuality);
	const pngSize = base64Size(png);
	const jpegSize = base64Size(jpeg);
	if (pngSize <= jpegSize && pngSize < maxBytes) return { bytes: png, mimeType: "image/png" };
	if (jpegSize < maxBytes) return { bytes: jpeg, mimeType: "image/jpeg" };
	for (const quality of [85, 70, 55, 40]) {
		if (quality === jpegQuality) continue;
		const bytes = image.get_bytes_jpeg(quality);
		if (base64Size(bytes) < maxBytes) return { bytes, mimeType: "image/jpeg" };
	}
}

export async function resizeImageInProcess(
	inputBytes: Uint8Array,
	mimeType: string,
	options?: ModelImageResizeOptions,
): Promise<ResizedImage | null> {
	const { maxWidth = 2000, maxHeight = 2000, maxBytes = 4.5 * 1024 * 1024, jpegQuality = 80 } = options ?? {};

	const photon = await loadPhoton();
	let image: PhotonImageType | undefined;
	try {
		const rawImage = photon.PhotonImage.new_from_byteslice(inputBytes);
		image = applyExifOrientation(photon, rawImage, inputBytes);
		if (image !== rawImage) rawImage.free();

		const originalWidth = image.get_width();
		const originalHeight = image.get_height();

		if (originalWidth <= maxWidth && originalHeight <= maxHeight && base64Size(inputBytes) < maxBytes) {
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

		let width = originalWidth;
		let height = originalHeight;
		if (width > maxWidth) {
			height = Math.round((height * maxWidth) / width);
			width = maxWidth;
		}
		if (height > maxHeight) {
			width = Math.round((width * maxHeight) / height);
			height = maxHeight;
		}

		while (true) {
			const resized = photon.resize(image, width, height, photon.SamplingFilter.Lanczos3);
			try {
				const candidate = encodeWithinBudget(resized, jpegQuality, maxBytes);
				if (candidate) {
					return {
						data: Buffer.from(candidate.bytes).toString("base64"),
						mimeType: candidate.mimeType,
						originalWidth, originalHeight, width, height, wasResized: true,
					};
				}
			} finally {
				resized.free();
			}
			if (width === 1 && height === 1) return null;
			width = Math.max(1, Math.floor(width * 0.75));
			height = Math.max(1, Math.floor(height * 0.75));
		}
	} catch {
		return null;
	} finally {
		if (image) {
			image.free();
		}
	}
}
