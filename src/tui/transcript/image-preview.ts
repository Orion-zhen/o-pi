import { getCellDimensions, getTerminalColorMode, rgbColor, styleText } from "@earendil-works/pi-tui";
import { applyExifOrientation } from "../../harness/platform/media/image/exif-orientation.ts";
import { loadPhoton, type PhotonImageType } from "../../harness/platform/media/image/photon.ts";

function halfBlocks(bytes: Uint8Array, columns: number) {
	const pixels = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const mode = getTerminalColorMode();
	const stride = columns * 4;
	function color(i: number) {
		// 透明部分沿用终端背景，奇数高度时最后一行也只画上半格。
		if (i >= pixels.byteLength || pixels.getUint8(i + 3) < 128) return;
		return rgbColor(pixels.getUint8(i), pixels.getUint8(i + 1), pixels.getUint8(i + 2));
	}
	const lines: string[] = [];
	for (let row = 0; row < pixels.byteLength; row += stride * 2) {
		let line = "";
		for (let i = row; i < row + stride; i += 4) {
			const top = color(i), bottom = color(i + stride);
			if (top) line += styleText("▀", bottom ? { fg: top, bg: bottom } : { fg: top }, mode);
			else line += bottom ? styleText("▄", { fg: bottom }, mode) : " ";
		}
		lines.push(line);
	}
	return lines;
}

export async function imagePreview(data: string, width: number, height: number): Promise<string[] | null> {
	const photon = await loadPhoton();
	if (!photon) return null;
	const owned: PhotonImageType[] = [];
	try {
		const bytes = Buffer.from(data, "base64");
		const raw = photon.PhotonImage.new_from_byteslice(bytes);
		owned.push(raw);
		const image = applyExifOrientation(photon, raw, bytes);
		if (image !== raw) owned.push(image);
		const { widthPx, heightPx } = getCellDimensions();
		const w = image.get_width(), h = image.get_height() * 2 * widthPx / heightPx;
		const scale = Math.min(1, width / w, height * 2 / h);
		const columns = Math.max(1, Math.round(w * scale));
		const rows = Math.max(1, Math.round(h * scale));
		const preview = photon.resize(image, columns, rows, photon.SamplingFilter.Lanczos3);
		owned.push(preview);
		return halfBlocks(preview.get_raw_pixels(), columns);
	} finally {
		for (const image of owned) image.free();
	}
}
