import type { Terminal } from "@earendil-works/pi-tui";
import { INLINE_IMAGE_TYPES } from "../../harness/platform/media/image/types.ts";
import type { PromptInput } from "../../protocol/session-actions.ts";

type Image = PromptInput["images"][number];
const prefix = "\x1b]5522;";
const timeout = 30_000;
const request = Buffer.from(INLINE_IMAGE_TYPES.join(" ")).toString("base64");
const mimeFields = new Map(INLINE_IMAGE_TYPES.map(type => [`mime=${Buffer.from(type).toString("base64")}`, type]));

export class ImageClipboard {
	private fragment = "";
	private fragmentTimer: ReturnType<typeof setTimeout> | undefined;
	private read: {
		id: string;
		timer: ReturnType<typeof setTimeout>;
		mimeType?: Image["mimeType"];
		chunks: Buffer[];
	} | undefined;

	constructor(private terminal: Terminal, private complete: (result: Image | string) => void) {}

	get pending() { return !!this.read; }

	start() {
		if (this.read) return;
		const id = crypto.randomUUID();
		const timer = setTimeout(() => this.finish("读取剪贴板超时"), timeout);
		this.read = { id, timer, chunks: [] };
		this.terminal.write(`${prefix}type=read:id=${id};${request}\x1b\\`);
	}

	cancel() {
		if (this.read) clearTimeout(this.read.timer);
		this.read = undefined;
		if (this.fragment === "\x1b") clearTimeout(this.fragmentTimer);
	}

	clearFragment() {
		clearTimeout(this.fragmentTimer);
		this.fragment = "";
	}

	private finish(result: Image | string) {
		this.cancel();
		this.complete(result);
	}

	// SSH 延迟时 pi-tui 会拆开 OSC。切换会话只取消读取，仍需收完旧帧。
	consume(data: string) {
		if (this.fragment) {
			if (this.fragment === "\x1b") clearTimeout(this.fragmentTimer);
			const end = data === "\x1b\\" || data === "\x07" || data === "\\" && this.fragment.endsWith("\x1b");
			const expected = prefix[this.fragment.length];
			if (end) data = this.fragment + data;
			else if (expected ? data === expected : data.length === 1 && (data >= " " || data === "\x1b")) {
				this.fragment += data;
				if (this.fragment === prefix) this.fragmentTimer = setTimeout(() => this.clearFragment(), timeout);
				return true;
			}
			this.clearFragment();
		}
		if (data === "\x1b]" || data === "\x1b" && this.pending) {
			this.fragment = data;
			// 单独的 Esc 也可能是回复的第一个字节。
			if (data === "\x1b") this.fragmentTimer = setTimeout(() => {
				this.fragment = "";
				this.finish("已取消粘贴");
			}, 300);
			return true;
		}
		if (!data.startsWith(prefix)) return false;
		this.receive(data);
		return true;
	}

	private receive(data: string) {
		const { read } = this;
		if (!read) return;
		const body = data.slice(prefix.length, data.endsWith("\x07") ? -1 : -2);
		const separator = body.indexOf(";");
		const fields = (separator < 0 ? body : body.slice(0, separator)).split(":");
		if (!fields.includes(`id=${read.id}`) || !fields.includes("type=read")) return;
		read.timer.refresh();
		const status = fields.find(field => field.startsWith("status="))?.slice(7);
		switch (status) {
			case "OK": break;
			case "DATA": {
				// 同一张图可能提供多种格式。只取第一种，每块都有独立的 Base64 填充。
				const field = fields.find(field => field.startsWith("mime="));
				const mime = field && mimeFields.get(field);
				if (!mime || read.mimeType && read.mimeType !== mime) break;
				read.mimeType = mime;
				const payload = body.slice(separator + 1);
				const bytes = Buffer.from(payload, "base64");
				if (bytes.toString("base64") !== payload) this.finish("剪贴板图片数据无效");
				else if (bytes.length) read.chunks.push(bytes);
				break;
			}
			case "DONE":
				this.finish(read.mimeType && read.chunks.length
					? { mimeType: read.mimeType, data: Buffer.concat(read.chunks).toString("base64") }
					: "剪贴板中没有支持的图片");
				break;
			case "EPERM": this.finish("终端拒绝访问剪贴板"); break;
			case "EBUSY": this.finish("剪贴板正忙，请重试"); break;
			default: this.finish("读取剪贴板失败");
		}
	}
}
